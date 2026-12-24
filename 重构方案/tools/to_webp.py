"""游戏图片转 WebP。原图不改动，转换结果放到单独的目录，路径为 <输出目录>/<原路径>.webp，由入口按浏览器支持情况返回。

用法：
  python -I to_webp.py <游戏目录> <输出目录> [--quality 88] [--jobs 6] [--sample 60]
    --sample N  只抽 N 张，比较几档画质的体积与失真，不写文件

规则：
  · 用 WebP 的“锐利色度”编码，避免红色、细线条发糊；
  · 与原图的结构相似度（SSIM，亮度）低于 0.96 的，改用更高画质重试；
  · PNG 一律无损转换，透明部分也原样保留；
  · 省不到 10% 的不转，继续用原图；
  · 已经转过且原图没变的跳过，可以反复运行。
"""
import argparse
import io
import json
import os
import random
import sys
from concurrent.futures import ProcessPoolExecutor

from PIL import Image, ImageMath

FOLDERS = ["image", "theme", "extension/十周年UI"]
MIN_SSIM = 0.96


def ssim(a, b):
    """亮度的结构相似度，按 8×8 小块计算后取平均。1 表示完全相同"""
    x, y = (i.convert("L").convert("F") for i in (a, b))
    if min(x.size) < 16:
        return 1.0
    mul = lambda p, q: ImageMath.lambda_eval(lambda v: v["p"] * v["q"], p=p, q=q)
    mean = lambda i: i.reduce(8).getdata()
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    total = count = 0
    for mx, my, xx, yy, xy in zip(mean(x), mean(y), mean(mul(x, x)), mean(mul(y, y)), mean(mul(x, y))):
        vx, vy, cov = xx - mx * mx, yy - my * my, xy - mx * my
        total += ((2 * mx * my + c1) * (2 * cov + c2)) / ((mx * mx + my * my + c1) * (vx + vy + c2))
        count += 1
    return total / count


def encode(image, quality):
    out = io.BytesIO()
    image.save(out, "WEBP", quality=quality, method=6, use_sharp_yuv=True, icc_profile=image.info.get("icc_profile"))
    return out.getvalue()


def load(path):
    image = Image.open(path)
    image.load()
    return image if image.mode in ("RGB", "RGBA") else image.convert("RGBA" if "transparency" in image.info else "RGB")


def convert(job):
    source, target, quality = job
    size = os.path.getsize(source)
    try:
        if os.path.exists(target) and os.path.getmtime(target) >= os.path.getmtime(source):
            return dict(state="已有", before=size, after=os.path.getsize(target))
        if source.lower().endswith(".png"):
            with Image.open(source) as raw:
                if getattr(raw, "n_frames", 1) > 1:
                    return dict(state="动图不转", before=size, after=size)
            image = load(source)
            out = io.BytesIO()
            image.save(out, "WEBP", lossless=True, quality=100, method=6, exact=True, icc_profile=image.info.get("icc_profile"))
            data = out.getvalue()
            if len(data) > size * 0.9:
                return dict(state="省得太少", before=size, after=size)
            back = Image.open(io.BytesIO(data)).convert(image.mode)
            if back.tobytes() != image.tobytes():
                return dict(state="无损核对不通过", before=size, after=size, name=source)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with open(target + ".part", "wb") as f:
                f.write(data)
            os.replace(target + ".part", target)
            return dict(state="已转换", before=size, after=len(data), ssim=1.0, quality=quality, name=source)
        image = load(source)
        for q in sorted({quality, 92, 95}):
            if q < quality:
                continue
            data = encode(image, q)
            score = ssim(image, Image.open(io.BytesIO(data)))
            if score >= MIN_SSIM:
                break
        else:
            return dict(state="失真偏大", before=size, after=size, ssim=score, name=source)
        if len(data) > size * 0.9:
            return dict(state="省得太少", before=size, after=size, ssim=score)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        # 先写临时文件再改名，中途停止不会留下半张图
        with open(target + ".part", "wb") as f:
            f.write(data)
        os.replace(target + ".part", target)
        return dict(state="已转换", before=size, after=len(data), ssim=score, quality=q, name=source)
    except Exception as e:
        return dict(state="读取失败", before=size, after=size, name=source, error=str(e))


def measure(path):
    image, size, result = load(path), os.path.getsize(path), {}
    for q in (82, 85, 88, 90):
        data = encode(image, q)
        result[q] = (len(data) / size, ssim(image, Image.open(io.BytesIO(data))))
    return size, result


def main():
    p = argparse.ArgumentParser()
    p.add_argument("game")
    p.add_argument("out", nargs="?")
    p.add_argument("--quality", type=int, default=88)
    p.add_argument("--jobs", type=int, default=6)
    p.add_argument("--sample", type=int)
    p.add_argument("--report")
    a = p.parse_args()
    files = []
    for folder in FOLDERS:
        for base, _, names in os.walk(os.path.join(a.game, folder)):
            files += [os.path.join(base, n) for n in sorted(names) if n.lower().endswith((".jpg", ".jpeg", ".png"))]
    if not files:
        sys.exit("没有找到图片：" + a.game)

    if a.sample:
        random.seed(1)
        chosen = random.sample(files, min(a.sample, len(files)))
        with ProcessPoolExecutor(a.jobs) as pool:
            rows = list(pool.map(measure, chosen))
        total = sum(s for s, _ in rows)
        for q in rows[0][1]:
            scores = [r[q][1] for _, r in rows]
            print(f"画质 {q}：体积为原来的 {sum(s * r[q][0] for s, r in rows) / total:.0%}，SSIM 平均 {sum(scores) / len(scores):.4f}，最低 {min(scores):.4f}")
        return

    jobs = [(f, os.path.join(a.out, os.path.relpath(f, a.game) + ".webp"), a.quality) for f in files]
    with ProcessPoolExecutor(a.jobs) as pool:
        rows = list(pool.map(convert, jobs, chunksize=8))
    states = {}
    for r in rows:
        states[r["state"]] = states.get(r["state"], 0) + 1
    scores = [r["ssim"] for r in rows if r["state"] == "已转换"]
    before, after = sum(r["before"] for r in rows), sum(r["after"] for r in rows)
    report = dict(图片=len(rows), 结果=states, 原大小MB=round(before / 1e6, 1), 现大小MB=round(after / 1e6, 1), SSIM平均=round(sum(scores) / len(scores), 4) if scores else None, SSIM最低=round(min(scores), 4) if scores else None, 提高画质重试=sum(1 for r in rows if r.get("quality", a.quality) > a.quality))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    for r in rows:
        if r["state"] in ("读取失败", "失真偏大", "无损核对不通过"):
            print(r["state"], os.path.relpath(r["name"], a.game), r.get("error", round(r.get("ssim", 0), 4)))
    if a.report:
        with open(a.report, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent="\t")


if __name__ == "__main__":
    main()
