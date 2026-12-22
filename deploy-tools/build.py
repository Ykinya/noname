"""Build the optimised files for the public copy: patched sources, preload list, brotli sidecars.
usage: build.py <game dir> <out dir> <lib index.js from server> [<requests json>]"""
import json, shutil, sys, concurrent.futures as cf
from pathlib import Path

SRC, OUT, LIB = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
REQS = Path(sys.argv[4]) if len(sys.argv) > 4 else None
TEXT = {".js", ".css", ".json", ".html", ".svg", ".atlas", ".txt"}

def patch(rel, pairs, source=None):
    text = (source or SRC / rel).read_text("utf-8")
    for old, new, count in pairs:
        found = text.count(old)
        if found != count: raise SystemExit(f"{rel}: expected {count} of {old!r}, found {found}")
        text = text.replace(old, new)
    p = OUT / rel; p.parent.mkdir(parents=True, exist_ok=True); p.write_text(text, "utf-8", newline="\n")

def compress(rel):
    import brotli
    src = OUT / rel if (OUT / rel).exists() else SRC / rel
    data = src.read_bytes()
    if len(data) < 600: return 0, 0
    br = brotli.compress(data, mode=brotli.MODE_TEXT, quality=11)
    if len(br) >= len(data): return 0, 0
    p = OUT / (str(rel) + ".br"); p.parent.mkdir(parents=True, exist_ok=True); p.write_bytes(br)
    return len(data), len(br)

if __name__ == "__main__":
    if OUT.exists(): shutil.rmtree(OUT)
    # fonts must not hide text while they load
    patch("noname/init/index.js", [("@font-face {font-family:", "@font-face {font-display: swap; font-family:", 5)])
    ext = "extension/十周年UI/src/styles/extension.css"
    n = (SRC / ext).read_text("utf-8").count("@font-face {")
    patch(ext, [("@font-face {", "@font-face {\n\tfont-display: swap;", n)])
    # background music only after the game itself has loaded
    patch("noname/ui/create/index.js", [("    game.playBackgroundMusic();\n    ui.backgroundMusic.autoplay = true;",
        "    setTimeout(() => { if (!ui.backgroundMusic.getAttribute(\"src\")) game.playBackgroundMusic(); }, 10000);\n    ui.backgroundMusic.autoplay = true;", 1)])
    # the server copy already carries the lobby address
    patch("noname/library/index.js", [], LIB)
    if REQS:
        seen = []
        for path, mode in json.loads(REQS.read_text("utf-8")):
            if path.endswith(".js") and mode == "script:cors" and path not in seen and (SRC / path.lstrip("/")).is_file(): seen.append(path)
        links = "".join(f'<link rel="modulepreload" href="{p}">\n' for p in seen)
        patch("index.html", [('\t<meta charset="UTF-8" />', '\t<meta charset="UTF-8" />\n' + links, 1)])
        print("preloaded modules:", len(seen))
    else:
        patch("index.html", [])
    tops = ["noname", "character", "card", "mode", "game", "layout", "theme", "extension", "node_modules", "_virtual"]
    rels = [p.relative_to(SRC) for t in tops for p in (SRC / t).rglob("*") if p.suffix in TEXT and p.is_file()] + [Path("index.html"), Path("noname.js")]
    with cf.ProcessPoolExecutor(max_workers=6) as ex:
        a = b = k = 0
        for x, y in ex.map(compress_entry := compress, rels, chunksize=8):
            a += x; b += y; k += bool(x)
    print(f"compressed {k} files: {a/1e6:.1f} -> {b/1e6:.1f} MB")
