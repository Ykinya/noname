// 无名杀公网版后端：只提供读取接口和起始页，静态文件由 Caddy 直接提供。只监听本机，不记录访客。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const root = "/opt/noname/www";
const port = 8124;
const extension = "十周年UI";
const play = "/?play=1";

function resolveInside(relative) {
	if (typeof relative !== "string" || relative.includes("\0")) throw new Error("EINVAL: invalid path");
	const target = path.resolve(root, relative);
	if (target !== root && !target.startsWith(root + path.sep)) throw new Error("EACCES: 只能访问游戏目录");
	return target;
}
const api = {
	"/checkFile": q => {
		const stat = fs.statSync(resolveInside(q.get("fileName")), { throwIfNoEntry: false });
		return !stat ? null : stat.isDirectory() ? "directory" : "file";
	},
	"/readFile": async q => (await fs.promises.readFile(resolveInside(q.get("fileName")))).toString("base64"),
	"/getFileList": async q => {
		const list = await fs.promises.readdir(resolveInside(q.get("dir")), { withFileTypes: true });
		return { folders: list.filter(i => i.isDirectory()).map(i => i.name), files: list.filter(i => i.isFile()).map(i => i.name) };
	},
};
const denied = () => { throw new Error("EROFS: 服务器上的游戏文件是只读的"); };
for (const name of ["/writeFile", "/createDir", "/removeFile", "/removeDir"]) api[name] = denied;

// 起始页：在进游戏前把扩展登记好，手机同时设好触屏模式，这样游戏只需加载一次。
const startPage = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>无名杀</title><body style="font:18px sans-serif;padding:2em">
<p id="msg">正在启动无名杀……首次打开需要下载游戏文件，请稍等</p><script type="module">
const name = ${JSON.stringify(extension)}, dbName = "noname_0.9_data", ua = navigator.userAgent.toLowerCase();
if (/firefox/.test(ua)) {
	document.getElementById("msg").textContent = "无名杀不支持 Firefox，请用 Edge 或 Chrome 打开。";
} else {
	try {
		// 公网加载较慢，把游戏自带的“最长载入时间”默认放宽到 60 秒
		if (!localStorage.getItem("noname_0.9_loadtime")) localStorage.setItem("noname_0.9_loadtime", "60000");
		// 服务器上不支持即时编译 TS，直接告诉游戏，省掉它首次打开时白白重载一遍
		sessionStorage.setItem("canUseTs", "false");
		const wait = req => new Promise((ok, no) => { req.onsuccess = () => ok(req.result); req.onerror = () => no(req.error); });
		// 与 noname/src/noname/init/index.ts 的 loadConfig 保持一致
		const open = indexedDB.open(dbName, 4);
		open.onupgradeneeded = () => {
			const db = open.result, has = db.objectStoreNames;
			if (!has.contains("video")) db.createObjectStore("video", { keyPath: "time" });
			for (const store of ["image", "audio", "config", "data"]) if (!has.contains(store)) db.createObjectStore(store);
		};
		const db = await wait(open);
		const tx = db.transaction("config", "readwrite"), store = tx.objectStore("config");
		const done = new Promise((ok, no) => { tx.oncomplete = ok; tx.onabort = tx.onerror = () => no(tx.error); });
		const [list, touched] = await Promise.all([wait(store.get("extensions")), wait(store.get("totouched"))]);
		const old = Array.isArray(list) ? list : [];
		if (!old.includes(name)) store.put(true, "extension_" + name + "_enable");
		store.put([...new Set([...old, name])], "extensions");
		if (!touched && "ontouchstart" in document) {
			store.put(true, "totouched");
			store.put(true, "touchscreen");
			if (/iphone|android/.test(ua)) store.put(true, "phonelayout");
		}
		await done;
		db.close();
	} catch (e) { console.error(e); }
	location.replace("${play}");
}
</script>`;
http.createServer(async (req, res) => {
	const send = (status, body, headers = {}) => res.writeHead(status, { "Cache-Control": "no-store", ...headers }).end(body);
	try {
		const url = new URL(req.url, "http://localhost");
		if (Object.hasOwn(api, url.pathname)) {
			let result;
			try {
				result = { success: true, data: (await api[url.pathname](url.searchParams)) ?? null };
			} catch (e) {
				result = { success: false, errorMsg: String(e.message).replaceAll(root, "") };
			}
			// 文件只读，查询结果可以放心缓存
			const cache = result.success ? { "Cache-Control": "private, max-age=3600, stale-while-revalidate=2592000" } : {};
			return send(200, JSON.stringify(result), { "Content-Type": "application/json; charset=utf-8", ...cache });
		}
		if (url.pathname === "/start" || url.pathname === "/") return send(200, startPage, { "Content-Type": "text/html; charset=utf-8" });
		send(404);
	} catch {
		if (!res.headersSent) res.writeHead(400);
		res.end();
	}
}).listen(port, "127.0.0.1");
