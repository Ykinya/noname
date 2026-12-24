#!/usr/bin/env bash
# 部署与回滚演练。在一台用完就扔的 Linux 上（GitHub 的构建机）按线上的样子搭一份旧版，再走一遍安装、切换、失败退回、回滚。
# 会改动 /opt/noname、/etc/caddy 和 systemd，不要在真正的服务器上运行。
# 用法：sudo NONAME_DRILL=1 bash drill.sh <release.mjs 的输出目录> <caddy 可执行文件> <node 可执行文件>
set -Eeuo pipefail
[ "${NONAME_DRILL:-}" = 1 ] && [ ! -e /opt/noname ] || { echo "只能在没有装过无名杀的一次性机器上演练"; exit 1; }
# 出错的命令可能正把输出丢进 /dev/null，所以一律写到标准错误
report() {
	{
		echo "✖ 演练在第 $1 行失败：$2"
		for unit in caddy noname noname-lobby noname-files noname-gateway; do
			echo "── $unit：$(systemctl is-active "$unit")"
			journalctl -q --no-pager -o cat -n 25 -u "$unit"
		done
		ss -Hltn
	} >&2 || true
}
trap 'report "$LINENO" "$BASH_COMMAND"' ERR

here=$(cd "$(dirname "$0")" && pwd)
plan=$(cd "$here/../.." && pwd)
release=$1 work=$(mktemp -d) smoke=通过
site=https://127.0.0.1:8443 lobby=/lobby/drill-secret
ctl() { bash "$plan/deploy/vps/noname-ctl" "$@"; }
step() { echo; echo "── $*"; }
fails() { local out; if out=$("$@" 2>&1); then echo "$out"; echo "✖ 这一步本该被拒绝：$*"; return 1; fi; echo "$out" | tail -2; }
live() { cat /opt/noname/state/live 2>/dev/null || echo legacy; }
is_live() { [ "$(live)" = "$1" ] || { echo "✖ 现在是 $(live)，预期 $1"; return 1; }; }
# 旧版用统一密码；新版用账号登录，凭据在 Cookie 里
login=drill:drill jar=$(mktemp)
page() { if [ "$(live)" = legacy ]; then curl -fsk -u "$login" "$site$1"; else curl -fsk -b "$jar" "$site$1"; fi; }
sign_in() { # 密码
	curl -fsk -c "$jar" -H 'X-Noname: 1' -H 'Content-Type: application/json' -d "{\"name\":\"drill\",\"password\":\"$1\"}" "$site/account/login" >/dev/null
}
# 连上大厅并保持；断开就失败。cookie 为空表示不登录
hold() { # 秒
	/opt/noname/node/bin/node -e 'process.env.NODE_TLS_REJECT_UNAUTHORIZED="0";const [,url,seconds,cookie]=process.argv,w=new WebSocket(url,{headers:cookie?{cookie}:{}});w.onopen=()=>console.log("连上了");w.onerror=w.onclose=()=>process.exit(1);setTimeout(()=>process.exit(0),seconds*1000)' "wss://127.0.0.1:8443$lobby" "$1" "$(awk '$6=="noname_session"{print $6"="$7}' "$jar")"
}
pid() { systemctl show -p MainPID --value "$1"; }

step "搭建旧版"
install -m 755 "$2" /usr/bin/caddy
mkdir -p /opt/noname/node/bin /opt/noname/lobby /etc/caddy
install -m 755 "$3" /opt/noname/node/bin/node
[ -x /usr/bin/node ] || ln -s /opt/noname/node/bin/node /usr/bin/node
cp -r "$plan/../noname" /opt/noname/www
mkdir -p /opt/noname/www/image/character /opt/noname/webp/image/character
printf 'original' >/opt/noname/www/image/character/drill.jpg
printf 'webp' >/opt/noname/webp/image/character/drill.jpg.webp
echo '// 只有旧版才有' >/opt/noname/www/legacy-only.js
cp "$plan/deploy-tools/server.mjs" /opt/noname/server.mjs 2>/dev/null || cp "$plan/../deploy-tools/server.mjs" /opt/noname/server.mjs
cp -r "$release/app/online/." /opt/noname/lobby/
chmod -R go=rX /opt/noname
id caddy >/dev/null 2>&1 || useradd --system --home-dir /var/lib/caddy --create-home --shell /usr/sbin/nologin caddy
cat >/etc/caddy/Caddyfile <<EOF
{
	admin off
	default_sni 127.0.0.1
	default_bind 127.0.0.1
	skip_install_trust
	https_port 8443
}

$site {
	tls {
		issuer internal
	}
	@private not path $lobby
	basic_auth @private {
		drill $(caddy hash-password --plaintext drill)
	}
	encode zstd gzip

	@media path *.png *.jpg *.jpeg *.webp *.gif *.mp3 *.woff2
	header @media Cache-Control "private, max-age=604800"
	header ?Cache-Control "no-cache"
	header X-Content-Type-Options nosniff

	reverse_proxy $lobby 127.0.0.1:8125

	@backend path /start /checkFile /readFile /getFileList /writeFile /createDir /removeFile /removeDir
	reverse_proxy @backend 127.0.0.1:8124

	@entry {
		path /
		not query play=1
	}
	reverse_proxy @entry 127.0.0.1:8124

	root * /opt/noname/www
	file_server
}
EOF
cp /etc/caddy/Caddyfile "$work/Caddyfile.legacy"
cat >/etc/systemd/system/caddy.service <<'EOF'
[Service]
Type=notify
User=caddy
Group=caddy
ExecStart=/usr/bin/caddy run --environ --config /etc/caddy/Caddyfile
# 和正式安装包一样：普通用户也能用 80 端口（自动跳转到 HTTPS、续期证书）
AmbientCapabilities=CAP_NET_BIND_SERVICE
[Install]
WantedBy=multi-user.target
EOF
unit() { printf '[Service]\nExecStart=%s\nEnvironment=%s\nDynamicUser=yes\nRestart=on-failure\n[Install]\nWantedBy=multi-user.target\n' "$2" "$3" >"/etc/systemd/system/$1.service"; }
unit noname "/usr/bin/node /opt/noname/server.mjs" "A=1"
unit noname-lobby "/usr/bin/node /opt/noname/lobby/cli.ts" "PORT=8125"
systemctl daemon-reload
caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile 2>&1 | tail -3
systemctl start noname noname-lobby caddy
sleep 3
# Caddy 起不来时 systemctl start 也可能返回成功，所以再确认一次
systemctl is-active caddy noname noname-lobby
ctl status
page /legacy-only.js >/dev/null

step "打包"
cp -r "$release" "$work/release"
make() { # 版本
	printf '{"version":"%s","node":">=22.18"}\n' "$1" >"$work/release/version.json"
	python3 "$plan/deploy/vps/pack.py" "$work/release" "$work"
}
make r1; make r2; make r3

step "校验不对的发布包要被拒绝"
cp "$work/noname-r1.tar.gz" "$work/bad.tar.gz"; cp "$work/noname-r1.tar.gz.sha256" "$work/bad.tar.gz.sha256"
printf 'x' >>"$work/bad.tar.gz"
fails ctl install "$work/bad.tar.gz"

step "安装 r1，不影响正在运行的旧版"
ctl install "$work/noname-r1.tar.gz"
is_live legacy
page /legacy-only.js >/dev/null

step "有人联机时拒绝切换"
/opt/noname/node/bin/node -e 'process.env.NODE_TLS_REJECT_UNAUTHORIZED="0";const w=new WebSocket(process.argv[1]);w.onopen=()=>console.log("连上了");w.onclose=()=>process.exit()' "wss://127.0.0.1:8443$lobby" &
client=$!
sleep 2
fails ctl switch r1
is_live legacy
kill $client; wait $client 2>/dev/null || true
sleep 1

step "旧版上修改统一密码，再改回来"
printf 'user: drill\npassword: drill\nlobby: x\n' >"$work/login.txt"
password() { printf '%s\n' "$1" | LOGIN_FILE=$work/login.txt ctl password; }
fails password 123
fails password 'a"b c$(id)'
password new-pass-1
fails page /
login=drill:new-pass-1
page / >/dev/null
grep -qx 'password: new-pass-1' "$work/login.txt" && grep -qx 'lobby: x' "$work/login.txt"
password drill-1
login=drill:drill-1
cp /etc/caddy/Caddyfile "$work/Caddyfile.legacy"

step "切换前先建好管理员账号，密码不出现在输出里"
fails ctl admin drill legacy
fails bash -c "printf '123\n' | bash '$plan/deploy/vps/noname-ctl' admin drill r1"
printf 'drill-pass\n' | ctl admin drill r1 | tee "$work/admin.txt"
grep -q '✔ 管理员 drill' "$work/admin.txt"
fails grep drill-pass "$work/admin.txt"

step "切换到 r1"
ctl switch r1
is_live r1
sign_in drill-pass
fails page /legacy-only.js
page "/?play=1" >/dev/null
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8135/healthz)" = 200 ]
! ss -Hltn | awk '{print $4}' | grep -E '^(0\.0\.0\.0|\*|\[::\]):(8134|8135)$' || { echo "✖ 内部端口暴露在外网网卡上"; exit 1; }

step "没登录什么都拿不到；登录后正常；重设密码后旧的登录失效"
status() { curl -sk -o /dev/null -w '%{http_code}' "$@"; }
[ "$(status -H 'Accept: text/html' "$site/?play=1")" = 302 ]
for path in /noname/ui/index.js /noname/game/index.js /image/character/drill.jpg "/readFile?fileName=index.html" /account/start; do
	[ "$(status "$site$path")" = 401 ] || { echo "✖ 没登录也能打开 $path"; exit 1; }
	page "$path" >/dev/null
done
[ "$(status "$site/login")" = 200 ] && [ "$(status "$site/online/theme.css")" = 200 ] && [ "$(status "$site/online/art/menu.svg")" = 200 ]
curl -sk -D - -o /dev/null -H 'X-Noname: 1' -d '{"name":"drill","password":"drill-pass"}' "$site/account/login" | grep -i '^set-cookie:.*httponly.*secure' >/dev/null
fails ctl password
mv "$jar" "$jar.keep"; : >"$jar"
fails hold 3
mv "$jar.keep" "$jar"
hold 3
printf 'drill-pass\n' | ctl admin drill >/dev/null
fails page "/?play=1"
sign_in drill-pass
page "/?play=1" >/dev/null
# 密码和凭据不写进日志
fails bash -c "journalctl -q --no-pager -u noname-files -u noname-gateway -u caddy | grep -F drill-pass"

step "用真实浏览器检查 r1"
sudo -u "${SUDO_USER:-nobody}" env HOME="$(eval echo "~${SUDO_USER:-nobody}")" BROWSER_PATH="${BROWSER_PATH:-}" BROWSER_ARGS="${BROWSER_ARGS:-}" SMOKE_LOGIN="drill:drill-pass" SMOKE_INSECURE=1 SMOKE_JPG=/image/character/drill.jpg "$3" "$here/smoke.mjs" "$site" "$lobby" || { smoke=失败; echo "（先记下，继续演练后面的步骤）"; }

step "回滚到旧版，计时"
begin=$SECONDS
ctl rollback
is_live legacy
cmp /etc/caddy/Caddyfile "$work/Caddyfile.legacy"
page /legacy-only.js >/dev/null
[ $((SECONDS - begin)) -lt 300 ]
echo "回滚用时 $((SECONDS - begin)) 秒（要求 300 秒以内）"

step "再切回 r1，然后升级到 r2：入口和网关都不重启，联机不断"
ctl switch r1
ctl install "$work/noname-r2.tar.gz"
caddy_pid=$(pid caddy) gateway_pid=$(pid noname-gateway)
hold 12 &
client=$!
sleep 1
ctl switch r2 --force
is_live r2
[ "$(pid caddy)" = "$caddy_pid" ] && [ "$(pid noname-gateway)" = "$gateway_pid" ]
wait $client

step "新版起不来时自动退回"
ctl install "$work/noname-r3.tar.gz"
echo 'throw new Error("演练：故意弄坏")' >/opt/noname/releases/r3/app/deploy/files/server.mjs
fails ctl switch r3
is_live r2
page "/?play=1" >/dev/null

step "Caddyfile 被手工改过时拒绝切换"
echo '# 手工改动' >>/etc/caddy/Caddyfile
fails ctl rollback
sed -i '$d' /etc/caddy/Caddyfile

step "账号库跨版本保留"
page /account/whoami | grep -q '"name":"drill"'

step "回到旧版，清理"
ctl switch legacy
page /legacy-only.js >/dev/null
[ -f /opt/noname/www/image/character/drill.jpg ]
ctl prune

step "删除旧版"
fails ctl remove-legacy --yes
ctl switch r2
ctl remove-legacy
[ -d /opt/noname/www ]
ctl remove-legacy --yes
[ ! -e /opt/noname/www ] && [ ! -e /opt/noname/lobby ]
page "/?play=1" >/dev/null
[ "$(page /image/character/drill.jpg)" = original ]
fails ctl switch legacy
fails ctl rollback
make r4; ctl install "$work/noname-r4.tar.gz"; ctl switch r4; ctl rollback
is_live r2
ctl status
echo
[ "$smoke" = 通过 ] || { echo "✖ 部署和回滚都正常，但真实浏览器检查没有通过，见上文"; trap - ERR; exit 1; }
echo "✔ 演练全部通过"
