"""由旧版的 Caddyfile 生成新版的。证书、绑定地址等全局和站点设置原样保留，只替换登录方式和内容部分。
用法：caddy-next.py <旧 Caddyfile> <patched-paths.txt> <安装目录> <文件服务端口> <网关端口>，结果写到标准输出"""
import re
import sys
from pathlib import Path

old, patched, root, files, gateway = sys.argv[1:]
text = Path(old).read_text("utf-8")
paths = Path(patched).read_text("utf-8").split()

# 旧文件里从 encode 到 file_server 之间就是“内容部分”；对不上说明文件被改过，宁可停下
found = re.findall(r"^\tencode zstd gzip\n.*?^\tfile_server\n", text, re.S | re.M)
lobby = re.findall(r"^\t@private not path (\S+)$", text, re.M)
if len(found) != 1 or len(lobby) != 1:
    sys.exit("Caddyfile 的结构和预期不同，没有生成新配置")

new = f"""\tencode zstd gzip

	# 联机
	handle {lobby[0]} {{
		reverse_proxy 127.0.0.1:{gateway}
	}}

	# 第一次打开先进起始页，再带着 ?play=1 进游戏
	@start {{
		path /
		not query play=1
	}}
	handle @start {{
		rewrite * /start
		reverse_proxy 127.0.0.1:{files}
	}}

	# 只读接口，以及由文件服务现场打补丁的文件
	@backend path /start /login /admin /account/* /checkFile /readFile /getFileList /writeFile /createDir /removeFile /removeDir /online/* {" ".join(p for p in paths if not p.startswith("/online/"))}
	handle @backend {{
		reverse_proxy 127.0.0.1:{files}
	}}

	handle /service-worker.js {{
		respond 404
	}}

	# 图片的 WebP 版本，可选：目录不存在时照常发送原图
	@webp {{
		path *.jpg *.jpeg *.png
		header Accept *image/webp*
		file {{
			root {root}/webp
			try_files {{path}}.webp
		}}
	}}
	handle @webp {{
		root * {root}/webp
		rewrite * {{path}}.webp
		header Content-Type image/webp
		header Cache-Control "private, max-age=2592000"
		header Vary Accept
		file_server
	}}

	handle {{
		root * {root}/current/www
		@jpg path *.jpg *.jpeg *.png
		header @jpg Vary Accept
		@media path *.png *.jpg *.jpeg *.webp *.gif *.mp3 *.wav *.ogg *.woff2 *.ttf
		header @media Cache-Control "private, max-age=2592000"
		@code not path *.png *.jpg *.jpeg *.webp *.gif *.mp3 *.wav *.ogg *.woff2 *.ttf
		header @code Cache-Control "no-cache"
		file_server {{
			precompressed br gzip
		}}
	}}

	header X-Content-Type-Options nosniff
	header Referrer-Policy no-referrer
"""
# 原来的统一密码换成账号登录：每个请求先问文件服务。登录页自己除外；联机连接由网关核对
password = re.findall(r"^\t@private not path \S+\n\tbasic_auth @private \{\n.*?^\t\}\n", text, re.S | re.M)
if len(password) != 1:
    sys.exit("Caddyfile 里的登录设置和预期不同，没有生成新配置")
login = f"""\t@private not path {lobby[0]} /login /account/* /online/theme.css /online/art/*
	forward_auth @private 127.0.0.1:{files} {{
		uri /account/check
		header_up -X-Forwarded-For
	}}
"""
sys.stdout.reconfigure(encoding="utf-8", newline="\n")
sys.stdout.write(text.replace(found[0], new).replace(password[0], login))
