"""把 release.mjs 的输出打成 VPS 用的 .tar.gz，并写出 .sha256。
用法：pack.py <release 目录> <输出目录>
不用系统自带的 tar：Windows 版会把中文文件名存成别的编码。"""
import gzip
import hashlib
import json
import sys
import tarfile
from pathlib import Path

source, target = Path(sys.argv[1]), Path(sys.argv[2])
version = json.loads((source / "version.json").read_text("utf-8"))["version"]
target.mkdir(parents=True, exist_ok=True)
package = target / f"noname-{version}.tar.gz"


def clean(info):
    info.uid = info.gid = 0
    info.uname = info.gname = "root"
    info.mode = 0o755 if info.isdir() or info.name.endswith("noname-ctl") else 0o644
    return info


# .br 占了大部分且压不动，压缩级别不必高
with open(package, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=6, filename="", mtime=0) as gz:
    with tarfile.open(fileobj=gz, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for name in ("version.json", "app", "www"):
            tar.add(source / name, arcname=name, filter=clean)
digest = hashlib.sha256(package.read_bytes()).hexdigest()
Path(f"{package}.sha256").write_text(f"{digest}  {package.name}\n", "utf-8", newline="\n")
print(f"{package}  {package.stat().st_size / 1e6:.1f} MB")
