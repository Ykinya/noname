// 只读文件接口 + 起始页 + 联机补丁（由 online/engine-patches.mjs 现场生成，不改动游戏目录）。
// 游戏的浏览器版靠这几个接口判断和读取文件（见 noname/init/browser.js）。
// 写入类接口一律拒绝：上游 packages/fs 能写能删，只适合本机开发，不能放到公网。
import http from "node:http";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createContentHash } from "../../online/content-hash.mjs";
import { createEngineOverlay } from "../../online/engine-patches.mjs";

const list = value => (value ?? "").split(",").map(s => s.trim()).filter(Boolean);

/** mediaRoot：图片、音频与代码分开存放时，代码目录里找不到的文件再到这里找 */
export function createFilesServer({ root, mediaRoot = root, extensions = [], lobbyPath = "/lobby", warm = false }) {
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

	// 起始页在进游戏前写好三件事：登记扩展、预填联机地址、手机触屏模式。这样不用改引擎源码，游戏也只需加载一次。
	const startPage = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>无名杀</title>
<body style="font:18px sans-serif;padding:2em"><p id="msg">正在启动无名杀……首次打开需要下载游戏文件，请稍等</p><script type="module">
const extensions = ${JSON.stringify(extensions)}, lobbyPath = ${JSON.stringify(lobbyPath)}, ua = navigator.userAgent.toLowerCase();
if (/firefox/.test(ua)) {
	document.getElementById("msg").textContent = "无名杀暂不支持 Firefox，请用 Edge 或 Chrome 打开。";
} else {
	try {
		// 上次打开后一直没有进入游戏，多半是某个扩展出错：让玩家选择停用全部扩展再进。8 秒不选就照常启动
		const query = new URLSearchParams(location.search);
		let safe = query.has("safe");
		if (!safe && localStorage.getItem("noname_boot_pending")) {
			safe = await new Promise(choose => {
				const msg = document.getElementById("msg");
				msg.textContent = "上次没能进入游戏。";
				for (const [text, value] of [["照常启动", false], ["安全模式：停用全部扩展", true]]) {
					const button = document.createElement("button");
					button.textContent = text;
					button.style.cssText = "display:block;font:inherit;margin:1em 0;padding:.5em 1em";
					button.onclick = () => choose(value);
					msg.after(button);
				}
				setTimeout(choose, 8000, false);
			});
			document.querySelectorAll("button").forEach(b => b.remove());
			document.getElementById("msg").textContent = "正在启动无名杀……";
		}
		localStorage.setItem("noname_boot_pending", "1");
		if (!localStorage.getItem("noname_0.9_loadtime")) localStorage.setItem("noname_0.9_loadtime", "60000");
		sessionStorage.setItem("canUseTs", "false");
		const wait = req => new Promise((ok, no) => { req.onsuccess = () => ok(req.result); req.onerror = () => no(req.error); });
		// 库名、版本、表结构与 noname/init/index.js 保持一致
		const open = indexedDB.open("noname_0.9_data", 4);
		open.onupgradeneeded = () => {
			const db = open.result, has = db.objectStoreNames;
			if (!has.contains("video")) db.createObjectStore("video", { keyPath: "time" });
			for (const name of ["image", "audio", "config", "data"]) if (!has.contains(name)) db.createObjectStore(name);
		};
		const db = await wait(open);
		const tx = db.transaction("config", "readwrite"), store = tx.objectStore("config");
		const done = new Promise((ok, no) => { tx.oncomplete = ok; tx.onabort = tx.onerror = () => no(tx.error); });
		const [saved, touched, lastIp, background] = await Promise.all(["extensions", "totouched", "last_ip", "image_background"].map(key => wait(store.get(key))));
		const old = Array.isArray(saved) ? saved : [];
		for (const name of extensions) if (!old.includes(name)) store.put(true, "extension_" + name + "_enable");
		if (safe) for (const name of [...old, ...extensions]) store.put(false, "extension_" + name + "_enable");
		store.put([...new Set([...old, ...extensions])], "extensions");
		if (!lastIp) store.put((location.protocol === "https:" ? "wss://" : "ws://") + location.host + lobbyPath, "last_ip");
		// 第一次来的玩家还没有背景设置：默认用“星梦”。自己选过的（包括选了“默认”）不改
		if (background === undefined) {
			store.put("planetarian_bg", "image_background");
			localStorage.setItem("noname_0.9_background", "planetarian_bg");
		}
		if (!touched && "ontouchstart" in document) {
			store.put(true, "totouched");
			store.put(true, "touchscreen");
			if (/iphone|android/.test(ua)) store.put(true, "phonelayout");
		}
		await done;
		db.close();
	} catch (e) { console.error(e); }
	location.replace("/?play=1");
}
</script></body></html>`;

	const server = http.createServer(async (req, res) => {
		const send = (status, body, headers = {}) => res.writeHead(status, { "Cache-Control": "no-store", ...headers }).end(body);
		try {
			const url = new URL(req.url, "http://localhost");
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
				return send(200, script, { ...headers, "Content-Type": "text/javascript; charset=utf-8" });
			}
			if (url.pathname === "/start") return send(200, startPage, { "Content-Type": "text/html; charset=utf-8" });
			if (url.pathname === "/healthz") {
				const ok = fs.existsSync(path.join(root, "noname.js"));
				return send(ok ? 200 : 503, JSON.stringify({ ok, resume: ok && overlay.status() }), { "Content-Type": "application/json" });
			}
			send(404);
		} catch {
			if (!res.headersSent) res.writeHead(400);
			res.end();
		}
	});
	/** 这个网址是否由本服务打补丁后发送 */
	server.handles = pathname => overlay(pathname) !== null;
	return server;
}

// 可能是通过符号链接（releases 的 current）运行的，要先换成真实路径再比较
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
	const { GAME_ROOT = "/srv/game", MEDIA_ROOT, PORT = "8124", HOST = "0.0.0.0", EXTENSIONS, LOBBY_PATH } = process.env;
	if (!fs.existsSync(path.join(GAME_ROOT, "noname.js"))) console.error(`警告：${GAME_ROOT} 里没有 noname.js，请检查 GAME_DIR 是否指向解压后的游戏目录`);
	const server = createFilesServer({ warm: true, root: GAME_ROOT, mediaRoot: MEDIA_ROOT || GAME_ROOT, extensions: list(EXTENSIONS), lobbyPath: LOBBY_PATH || "/lobby" });
	server.listen(Number(PORT), HOST, () => console.log(`files 已启动，端口 ${PORT}`));
	for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
}
