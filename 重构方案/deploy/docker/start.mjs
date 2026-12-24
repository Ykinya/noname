// 容器入口：同时运行 Caddy（入口）、文件服务、联机网关。任何一个退出，整个容器就退出，由 Docker 重启。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const { MEDIA_ROOT = "/srv/media" } = process.env;
if (!fs.existsSync(`${MEDIA_ROOT}/image`)) console.warn(`提示：${MEDIA_ROOT} 里没有 image 目录。镜像不含图片、音频和字体，用安装向导（setup）可以自动下载；没有它们，游戏能进但没有图片和声音`);

// 可选的登录密码。Caddy 只接受摘要，所以启动时现算；明文不传给任何子进程
const { SITE_USER = "noname", SITE_PASSWORD = "" } = process.env;
delete process.env.SITE_PASSWORD;
let auth = "# 没有设置密码\n";
const { ACCOUNTS = "off", LOBBY_PATH = "/lobby", ACCOUNTS_DB = "/data/accounts/accounts.db" } = process.env;
const accounts = /^(on|1|true|yes)$/i.test(ACCOUNTS);
if (accounts) {
	fs.mkdirSync(path.dirname(ACCOUNTS_DB), { recursive: true, mode: 0o700 });
	if (SITE_PASSWORD) console.warn("提示：已启用账号，SITE_PASSWORD 不再起作用");
	// 登录页自己不用登录；联机连接由网关核对
	auth = `@private not path ${LOBBY_PATH} /login /account/* /online/theme.css /online/art/*
forward_auth @private 127.0.0.1:8124 {
	uri /account/check
	header_up -X-Forwarded-For
}
`;
} else if (SITE_PASSWORD) {
	if (!/^[\w.-]{1,32}$/.test(SITE_USER) || /[\r\n]/.test(SITE_PASSWORD)) throw new Error("SITE_USER 只能用字母、数字、点、横线；SITE_PASSWORD 不能换行");
	const { stdout, stderr } = spawnSync("caddy", ["hash-password"], { input: SITE_PASSWORD, encoding: "utf8" });
	const hash = stdout?.trim();
	if (!/^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(hash)) throw new Error(`生成密码摘要失败：${stderr}`);
	// 联机连接不带登录信息，所以联机路径除外
	auth = `@private not path ${LOBBY_PATH}\nbasic_auth @private {\n\t${SITE_USER} ${hash}\n}\n`;
}
fs.writeFileSync("/tmp/noname-auth.caddy", auth, { mode: 0o600 });

const env = extra => ({ ...process.env, ...extra });
const programs = {
	文件服务: spawn("node", ["/srv/app/deploy/files/server.mjs"], { stdio: "inherit", env: env({ HOST: "127.0.0.1", PORT: "8124", GAME_ROOT: "/srv/www", MEDIA_ROOT, GATEWAY_STATUS: "http://127.0.0.1:8082/healthz", ACCOUNTS_DB: accounts ? ACCOUNTS_DB : "" }) }),
	网关: spawn("node", ["/srv/app/online/cli.ts"], { stdio: "inherit", env: env({ HOST: "127.0.0.1", PORT: "8082", ACCOUNTS_URL: accounts ? "http://127.0.0.1:8124/account/whoami" : "" }) }),
	入口: spawn("caddy", ["run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"], { stdio: "inherit" }),
};
let stopping = false;
const stop = code => {
	if (stopping) return;
	stopping = true;
	process.exitCode = code;
	for (const child of Object.values(programs)) child.kill("SIGTERM");
	setTimeout(() => process.exit(code), 8000).unref();
};
for (const [name, child] of Object.entries(programs)) {
	child.on("error", e => (console.error(`${name}无法启动：${e.message}`), stop(1)));
	child.on("exit", (code, signal) => {
		if (!stopping) console.error(`${name}已退出（${signal ?? code}）`);
		stop(1);
	});
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(0));
