// 容器入口：同时运行 Caddy（入口）、文件服务、联机网关。任何一个退出，整个容器就退出，由 Docker 重启。
import { spawn } from "node:child_process";
import fs from "node:fs";

const { MEDIA_ROOT = "/srv/media" } = process.env;
if (!fs.existsSync(`${MEDIA_ROOT}/image`)) console.warn(`提示：${MEDIA_ROOT} 里没有 image 目录。镜像不含图片、音频和字体，请把解压后的游戏目录挂载到 ${MEDIA_ROOT}，否则游戏能进但没有图片和声音`);

const env = extra => ({ ...process.env, ...extra });
const programs = {
	文件服务: spawn("node", ["/srv/app/deploy/files/server.mjs"], { stdio: "inherit", env: env({ HOST: "127.0.0.1", PORT: "8124", GAME_ROOT: "/srv/www", MEDIA_ROOT }) }),
	网关: spawn("node", ["/srv/app/online/cli.ts"], { stdio: "inherit", env: env({ HOST: "127.0.0.1", PORT: "8082" }) }),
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
