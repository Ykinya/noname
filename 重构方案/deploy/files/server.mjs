// 只读文件接口 + 起始页 + 联机补丁（由 online/engine-patches.mjs 现场生成，不改动游戏目录）。
// 游戏的浏览器版靠这几个接口判断和读取文件（见 noname/init/browser.js）。
// 写入类接口一律拒绝：上游 packages/fs 能写能删，只适合本机开发，不能放到公网。
import http from "node:http";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";
import { createAccounts } from "../../online/accounts.ts";
import { createAccountsHttp } from "../../online/accounts-http.ts";
import { createContentHash } from "../../online/content-hash.mjs";
import { checkPack } from "../../online/pack.mjs";
import { browserModule, createEngineOverlay } from "../../online/engine-patches.mjs";

/** 由文件服务发送的代码自己压缩：比入口现场压缩小得多，每个版本只压一次 */
const brotli = promisify(zlib.brotliCompress);

/** 内容版本：任何一个文件的大小或时间变了就不同。浏览器按它缓存代码（online/sw.ts） */
async function contentVersion(roots, extra) {
	const hash = createHash("sha256").update(extra);
	for (const root of new Set(roots)) {
		const names = (await fs.promises.readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])).filter(e => e.isFile() && !e.name.endsWith(".br")).map(e => path.join(e.parentPath, e.name)).sort();
		for (let i = 0; i < names.length; i += 200) for (const [n, s] of (await Promise.all(names.slice(i, i + 200).map(name => fs.promises.stat(name).catch(() => null)))).entries()) if (s) hash.update(`${path.relative(root, names[i + n])} ${s.size} ${Math.round(s.mtimeMs)}\n`);
	}
	return hash.digest("base64url").slice(0, 16);
}

const list = value => (value ?? "").split(",").map(s => s.trim()).filter(Boolean);

/**
 * mediaRoot：图片、音频与代码分开存放时，代码目录里找不到的文件再到这里找。
 * accounts：账号库（online/accounts.ts）。不给就没有账号功能，和以前一样；feedbackDir：问题反馈的图片放在哪儿；gatewayStatus 取网关的运行情况，显示在后台
 */
export function createFilesServer({ root, mediaRoot = root, extensions = [], lobbyPath = "/lobby", warm = false, accounts, gatewayStatus, feedbackDir, version: testVersion, pack: packPath = path.join(import.meta.dirname, "../../pack") }) {
	root = path.resolve(root);
	mediaRoot = path.resolve(mediaRoot);
	const overlay = createEngineOverlay(root), contentHash = createContentHash(root);
	if (warm) contentHash().catch(() => {}); // 启动时先算好，不让第一位玩家等

	const resolveIn = (base, relative) => {
		if (typeof relative !== "string" || relative.includes("\0")) throw new Error("EINVAL: invalid path");
		const target = path.resolve(base, relative);
		if (target !== base && !target.startsWith(base + path.sep)) throw new Error("EACCES: 只能访问游戏目录");
		return target;
	};
	const inside = relative => {
		const target = resolveIn(root, relative);
		return mediaRoot === root || fs.existsSync(target) ? target : resolveIn(mediaRoot, relative);
	};
	const denied = () => {
		throw new Error("EROFS: 服务器上的游戏文件是只读的");
	};
	const api = {
		"/checkFile": q => {
			const stat = fs.statSync(inside(q.get("fileName")), { throwIfNoEntry: false });
			return !stat ? null : stat.isDirectory() ? "directory" : "file";
		},
		"/readFile": async q => (await fs.promises.readFile(inside(q.get("fileName")))).toString("base64"),
		"/getFileList": async q => {
			const dirs = [...new Set([resolveIn(root, q.get("dir")), resolveIn(mediaRoot, q.get("dir"))])].filter(dir => fs.existsSync(dir));
			if (!dirs.length) throw new Error("ENOENT: 目录不存在");
			const entries = (await Promise.all(dirs.map(dir => fs.promises.readdir(dir, { withFileTypes: true })))).flat();
			const names = test => [...new Set(entries.filter(test).map(i => i.name))];
			return { folders: names(i => i.isDirectory()), files: names(i => i.isFile()) };
		},
		"/writeFile": denied,
		"/createDir": denied,
		"/removeFile": denied,
		"/removeDir": denied,
	};

	// 十周年 UI 第一次打开会问要不要换布局、再弹欢迎窗口，会挡住大厅，所以替新玩家先设好
	const defaults = {};
	const decade = path.join(root, "extension/十周年UI/info.json");
	if (extensions.includes("十周年UI") && fs.existsSync(decade)) Object.assign(defaults, { layout: "nova", extension_十周年UI_welcomeVersion: JSON.parse(fs.readFileSync(decade, "utf8")).version });
	const own = path.join(import.meta.dirname, "../../online");
	const version = testVersion ?? contentVersion([root, mediaRoot], fs.readdirSync(own, { recursive: true, withFileTypes: true }).filter(e => e.isFile() && !/node_modules|[\\/]test$/.test(e.parentPath)).map(e => fs.readFileSync(path.join(e.parentPath, e.name))).reduce((hash, data) => hash.update(data), createHash("sha256")).digest("hex"));
	const pack = checkPack(packPath, root, overlay);
	const worker = browserModule("sw.ts");
	const compressed = new Map();
	const compress = (text, etag) => {
		if (!compressed.has(etag)) {
			if (compressed.size > 60) compressed.clear();
			compressed.set(etag, brotli(text, { params: { [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT, [zlib.constants.BROTLI_PARAM_QUALITY]: 10 } }));
		}
		return compressed.get(etag);
	};
	const options = JSON.stringify({ extensions, lobbyPath, accounts: !!accounts, defaults }).replaceAll("<", "\\u003c");
	const pages = path.join(import.meta.dirname, "../../online/pages");
	const startPage = fs.readFileSync(path.join(pages, "start.html"), "utf8").replace("{{options}}", () => options);
	const account = accounts && createAccountsHttp(accounts, { lobbyPath, status: gatewayStatus, feedbackDir });

	const server = http.createServer(async (req, res) => {
		const send = (status, body, headers = {}) => res.writeHead(status, { "Cache-Control": "no-store", ...headers }).end(body);
		try {
			const url = new URL(req.url, "http://localhost");
			if (account && (await account(req, res, url))) return;
			if (Object.hasOwn(api, url.pathname)) {
				let result;
				try {
					result = { success: true, data: (await api[url.pathname](url.searchParams)) ?? null };
				} catch (e) {
					result = { success: false, errorMsg: String(e.message).replaceAll(root, "").replaceAll(mediaRoot, "") };
				}
				return send(200, JSON.stringify(result), { "Content-Type": "application/json; charset=utf-8" });
			}
			// 各扩展的版本要求与内容哈希，供浏览器做加载检查和联机比对
			if (url.pathname === "/online/extensions.json") return send(200, JSON.stringify(await contentHash()), { "Content-Type": "application/json; charset=utf-8" });
			const script = overlay(decodeURIComponent(url.pathname));
			if (script !== null) {
				const etag = `"${createHash("sha1").update(script).digest("base64url")}"`;
				const headers = { "Cache-Control": "no-cache", ETag: etag };
				// 入口压缩后可能把标记改成弱标记或加后缀，所以用包含判断
				if (req.headers["if-none-match"]?.includes(etag.slice(1, -1))) return send(304, undefined, headers);
				if (/\bbr\b/.test(req.headers["accept-encoding"] ?? "") && script.length > 600) return send(200, await compress(script, etag), { ...headers, "Content-Encoding": "br", Vary: "Accept-Encoding", "Content-Type": "text/javascript; charset=utf-8" });
				return send(200, script, { ...headers, "Content-Type": "text/javascript; charset=utf-8" });
			}
			// 样式和图案：登录页也要用，所以不登录也能取
			const asset = /^\/online\/((?:theme|settings|buttons|mobile|table|home|gallery|shell)\.css|common-media\.json|art\/[\w-]+\.svg)$/.exec(url.pathname);
			if (asset) {
				const file = path.join(pages, asset[1]);
				if (!fs.existsSync(file)) return send(404);
				return send(200, fs.readFileSync(file), { "Content-Type": { ".svg": "image/svg+xml", ".css": "text/css; charset=utf-8", ".json": "application/json" }[path.extname(file)], "Cache-Control": file.endsWith(".svg") ? "public, max-age=86400" : "no-cache" });
			}
			if (url.pathname === "/online/version") return send(200, typeof version === "function" ? version() : await version, { "Content-Type": "text/plain" });
			// 只发压缩过的：支持 Service Worker 的浏览器都认 Brotli
			if (url.pathname === "/online/pack") {
				if (!pack || !/\bbr\b/.test(req.headers["accept-encoding"] ?? "")) return send(404);
				res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Content-Encoding": "br", "Content-Length": fs.statSync(pack).size, "Cache-Control": "no-store" });
				return void fs.createReadStream(pack).on("error", () => res.destroy()).pipe(res);
			}
			if (url.pathname === "/online/sw.js") return send(200, worker, { "Content-Type": "text/javascript; charset=utf-8", "Service-Worker-Allowed": "/" });
			if (url.pathname === "/start") return send(200, startPage, { "Content-Type": "text/html; charset=utf-8" });
			if (url.pathname === "/healthz") {
				const ok = fs.existsSync(path.join(root, "noname.js"));
				return send(ok ? 200 : 503, JSON.stringify({ ok, resume: ok && overlay.status(), ...(accounts && { accounts: accounts.hasAdmin() ? "ready" : "no-admin" }) }), { "Content-Type": "application/json" });
			}
			send(404);
		} catch {
			if (!res.headersSent) res.writeHead(400);
			res.end();
		}
	});
	// 大文件提前压好，不让第一位玩家等
	if (warm) for (const name of overlay.names) {
		const script = overlay(name);
		if (script && script.length > 600) compress(script, `"${createHash("sha1").update(script).digest("base64url")}"`).catch(() => {});
	}
	/** 这个网址是否由本服务打补丁后发送 */
	server.handles = pathname => overlay(pathname) !== null;
	return server;
}

// 可能是通过符号链接（releases 的 current）运行的，要先换成真实路径再比较
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
	const { GAME_ROOT = "/srv/game", MEDIA_ROOT, PORT = "8124", HOST = "0.0.0.0", EXTENSIONS, LOBBY_PATH, ACCOUNTS_DB, GATEWAY_STATUS } = process.env;
	if (!fs.existsSync(path.join(GAME_ROOT, "noname.js"))) console.error(`警告：${GAME_ROOT} 里没有 noname.js，请检查 GAME_DIR 是否指向解压后的游戏目录`);
	const accounts = ACCOUNTS_DB ? createAccounts(ACCOUNTS_DB) : undefined;
	if (accounts && !accounts.hasAdmin()) console.log("还没有管理员账号，请先创建一个（见运维说明）");
	const gatewayStatus = GATEWAY_STATUS && (async () => (await fetch(GATEWAY_STATUS, { signal: AbortSignal.timeout(2000) })).json());
	const server = createFilesServer({ accounts, gatewayStatus: gatewayStatus || undefined, feedbackDir: ACCOUNTS_DB && path.join(path.dirname(ACCOUNTS_DB), "feedback"), warm: true, root: GAME_ROOT, mediaRoot: MEDIA_ROOT || GAME_ROOT, extensions: list(EXTENSIONS), lobbyPath: LOBBY_PATH || "/lobby" });
	server.listen(Number(PORT), HOST, () => console.log(`files 已启动，端口 ${PORT}`));
	for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
}
