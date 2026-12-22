"""Subset the game fonts to the characters the game uses plus the common GB2312 set (names, chat)."""
import os, sys, concurrent.futures as cf
from pathlib import Path

ROOT = Path(sys.argv[1]); OUT = Path(sys.argv[2])
UI = ROOT / "extension/十周年UI/ui/assets/fonts"
FONTS = sorted(ROOT.glob("font/*.woff2")) + sorted(p for p in UI.iterdir() if p.suffix in {".ttf", ".woff2"})

def used_chars():
    chars = set()
    for top in ["noname", "character", "card", "mode", "game", "layout", "extension"]:
        for p in (ROOT / top).rglob("*"):
            if p.suffix in {".js", ".json", ".css", ".html", ".txt"} and p.is_file():
                chars |= set(p.read_text("utf-8", "ignore"))
    # escaped text such as \u6740
    for hi in range(0xB0, 0xF8):                       # all 6763 GB2312 characters
        for lo in range(0xA1, 0xFF):
            try: chars.add(bytes([hi, lo]).decode("gb2312"))
            except UnicodeDecodeError: pass
    chars |= {chr(c) for r in [(0x20, 0x17F), (0x2000, 0x206F), (0x2160, 0x217F), (0x2460, 0x24FF), (0x25A0, 0x266F), (0x3000, 0x303F), (0xFF00, 0xFFEF)] for c in range(*r)}
    return {ord(c) for c in chars}

def work(args):
    path, codes = args
    from fontTools import subset
    from fontTools.ttLib import TTFont
    rel = Path(path).relative_to(ROOT); out = OUT / rel; out.parent.mkdir(parents=True, exist_ok=True)
    opt = subset.Options(); opt.flavor = "woff2"; opt.hinting = False; opt.notdef_outline = True
    opt.name_IDs = ["*"]; opt.ignore_missing_unicodes = True; opt.drop_tables += ["DSIG"]
    font = TTFont(path, lazy=False); before = set(font.getBestCmap() or {})
    s = subset.Subsetter(opt); s.populate(unicodes=codes); s.subset(font)
    font.flavor = "woff2"; font.save(out)
    kept = set(TTFont(out).getBestCmap() or {})
    lost = (before & codes) - kept
    return str(rel), os.path.getsize(path), out.stat().st_size, len(before), len(kept), len(lost)

if __name__ == "__main__":
    codes = used_chars(); print("characters kept:", len(codes), flush=True)
    with cf.ProcessPoolExecutor(max_workers=max(2, min(6, (os.cpu_count() or 4) - 2))) as ex:
        total = [0, 0]
        for rel, a, b, n0, n1, lost in ex.map(work, [(str(f), codes) for f in FONTS]):
            if b >= a: (OUT / rel).unlink(); b = a
            total[0] += a; total[1] += b
            print(f"{rel}: {a/1e6:.2f} -> {b/1e6:.2f} MB, glyphs {n0} -> {n1}, wrongly lost {lost}", flush=True)
    print(f"total {total[0]/1e6:.1f} -> {total[1]/1e6:.1f} MB")
