import json, sys, brotli
from pathlib import Path
from urllib.parse import quote
d = Path(sys.argv[1]); p = d / "opt/index.html"; t = p.read_text("utf-8")
css = []
for path, mode in json.loads((d / "list-reqs.json").read_text("utf-8")):
    if path.endswith(".css") and mode == "style:no-cors" and path not in css and (Path(sys.argv[2]) / path.lstrip("/")).is_file(): css.append(path)
mark = '\t<meta charset="UTF-8" />\n'
assert t.count(mark) == 1 and 'as="style"' not in t
t = t.replace(mark, mark + "".join(f'<link rel="preload" as="style" href="{quote(c)}">\n' for c in css))
p.write_text(t, "utf-8", newline="\n"); Path(str(p) + ".br").write_bytes(brotli.compress(t.encode(), quality=11))
print("css preloaded:", len(css))
