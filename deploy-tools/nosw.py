import re, sys, brotli
from pathlib import Path
p = Path(sys.argv[1]) / "index.html"; t = p.read_text("utf-8")
block = re.compile(r'<script type="module">// src/entry\.ts\n.*?</script>', re.S)
assert len(block.findall(t)) == 1 and "serviceWorker.register" in block.findall(t)[0]
new = '<script type="module">\n// public read-only copy: no on-the-fly TypeScript, so drop the service worker (it forced a full reload)\nnavigator.serviceWorker?.getRegistrations().then(list => list.forEach(r => r.unregister()));\n</script>'
t = block.sub(lambda m: new, t); p.write_text(t, "utf-8", newline="\n")
Path(str(p) + ".br").write_bytes(brotli.compress(t.encode(), quality=11)); print("index.html", len(t), "register left:", t.count("serviceWorker.register"))
