// 无名杀本地启动器：提供网页和游戏需要的文件接口，只允许本机访问，只能读写 noname 文件夹。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "noname");
// 游戏设置按网址（含端口）存在浏览器里，改端口会看不到原来的设置。
const port = Number(process.env.NONAME_PORT) || 8123;
const extension = "十周年UI";
const home = `http://localhost:${port}`;

const types = {
	".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
	".txt": "text/plain", ".md": "text/plain", ".atlas": "text/plain", ".svg": "image/svg+xml", ".png": "image/png",
	".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon",
	".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".mp4": "video/mp4", ".woff2": "font/woff2",
	".woff": "font/woff", ".ttf": "font/ttf", ".wasm": "application/wasm",
};
const contentType = file => {
	const type = types[path.extname(file).toLowerCase()] ?? "application/octet-stream";
	return /^text|javascript|json|svg/.test(type) ? `${type}; charset=utf-8` : type;
};

/** 把请求里的路径限制在游戏目录内 */
function resolveInside(relative) {
	if (typeof relative !== "string" || relative.includes("\0")) throw new Error("EINVAL: invalid path");
	const target = path.resolve(root, relative);
	if (target !== root && !target.startsWith(root + path.sep)) throw new Error("EACCES: 只能访问游戏目录");
	return target;
}
function resolveChild(relative) {
	const target = resolveInside(relative);
	if (target === root) throw new Error("EACCES: 不能修改游戏根目录");
	return target;
}
async function readBody(req) {
	const chunks = [];
	for await (const chunk of req) chunks.push(chunk);
	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** 接口格式见 noname/src/noname/init/browser.js */
const api = {
	"GET /checkFile": q => {
		const stat = fs.statSync(resolveInside(q.get("fileName")), { throwIfNoEntry: false });
		return !stat ? null : stat.isDirectory() ? "directory" : "file";
	},
	"GET /readFile": async q => (await fs.promises.readFile(resolveInside(q.get("fileName")))).toString("base64"),
	"GET /getFileList": async q => {
		const list = await fs.promises.readdir(resolveInside(q.get("dir")), { withFileTypes: true });
		return { folders: list.filter(i => i.isDirectory()).map(i => i.name), files: list.filter(i => i.isFile()).map(i => i.name) };
	},
	"POST /writeFile": async (q, req) => {
		const { path: relative, data } = await readBody(req);
		const target = resolveChild(relative);
		if (!Array.isArray(data)) throw new Error("EINVAL: invalid data");
		await fs.promises.mkdir(path.dirname(target), { recursive: true });
		await fs.promises.writeFile(target, Uint8Array.from(data));
	},
	"GET /createDir": async q => void (await fs.promises.mkdir(resolveChild(q.get("dir")), { recursive: true })),
	"GET /removeFile": async q => void (await fs.promises.unlink(resolveChild(q.get("fileName")))),
	"GET /removeDir": async q => void (await fs.promises.rm(resolveChild(q.get("dir")), { recursive: true })),
};

// 起始页：扩展还没登记时才走一次导入，顺便清掉重复登记。
const startPage = (hasExtension, token) => `<!doctype html><meta charset="utf-8"><title>无名杀</title><body style="font:18px sans-serif;padding:2em">
<p id="msg">正在启动无名杀……</p><script type="module">
const name = ${JSON.stringify(extension)}, dbName = "noname_0.9_data";
if (/firefox/i.test(navigator.userAgent)) {
	document.getElementById("msg").textContent = "无名杀不支持 Firefox，请用 Edge 或 Chrome 打开 ${home}/start";
} else {
	let imported = false;
	try {
		if ((await indexedDB.databases()).some(db => db.name === dbName)) {
			const wait = req => new Promise((ok, no) => { req.onsuccess = () => ok(req.result); req.onerror = () => no(req.error); });
			const db = await wait(indexedDB.open(dbName));
			if (db.objectStoreNames.contains("config")) {
				const store = db.transaction("config", "readwrite").objectStore("config");
				const list = await wait(store.get("extensions"));
				if (Array.isArray(list)) {
					imported = list.includes(name);
					const unique = [...new Set(list)];
					if (unique.length !== list.length) await wait(store.put(unique, "extensions"));
				}
			}
			db.close();
		}
	} catch (e) { console.error(e); imported = true; }
	location.replace(${hasExtension} && !imported ? "/?importExtensionName=" + encodeURIComponent(name) + "&once=${token}" : "/");
}
</script>`;

const tokens = new Set();

async function handle(req, res) {
	const send = (status, body, headers = {}) => res.writeHead(status, { "Cache-Control": "no-cache", ...headers }).end(body);
	// 防止其他网站借浏览器访问本服务
	if (req.headers.host !== `localhost:${port}` && req.headers.host !== `127.0.0.1:${port}`) return send(403);

	const url = new URL(req.url, home);
	const pathname = decodeURIComponent(url.pathname);

	const route = api[`${req.method} ${pathname}`];
	if (route) {
		if (req.headers["sec-fetch-site"] !== "same-origin") return send(403);
		let result;
		try {
			result = { success: true, data: (await route(url.searchParams, req)) ?? null };
		} catch (e) {
			result = { success: false, errorMsg: String(e.message) };
		}
		return send(200, JSON.stringify(result), { "Content-Type": "application/json; charset=utf-8" });
	}
	if (req.method !== "GET" && req.method !== "HEAD") return send(405);

	if (pathname === "/launcher-ping") return send(200, "noname-launcher");
	if (pathname === "/start") {
		const token = randomUUID();
		tokens.add(token);
		const hasExtension = fs.existsSync(path.join(root, "extension", extension, "extension.js"));
		return send(200, startPage(hasExtension, token), { "Content-Type": "text/html; charset=utf-8" });
	}
	// 导入地址只生效一次，之后刷新就回起始页重新判断（游戏首次打开会自己刷新一次，那时可能还没登记）
	if (pathname === "/" && url.searchParams.has("importExtensionName") && !tokens.delete(url.searchParams.get("once"))) {
		return send(302, undefined, { Location: "/start" });
	}

	let file, stat;
	try {
		file = resolveInside("." + (pathname.endsWith("/") ? pathname + "index.html" : pathname));
		stat = await fs.promises.stat(file);
	} catch {}
	if (!stat?.isFile()) return send(404);
	res.writeHead(200, { "Content-Type": contentType(file), "Content-Length": stat.size, "Cache-Control": "no-cache" });
	if (req.method === "HEAD") return res.end();
	fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
}

function openBrowser() {
	if (process.env.NONAME_NO_OPEN) return;
	spawn("cmd", ["/c", "start", "", `${home}/start`], { stdio: "ignore", windowsHide: true });
}

if (!fs.existsSync(path.join(root, "index.html"))) {
	console.error(`找不到游戏文件：${root}`);
	process.exit(1);
}

const server = http.createServer((req, res) => {
	handle(req, res).catch(e => {
		if (!res.headersSent) res.writeHead(400);
		res.end();
		console.error(req.method, req.url, e.message);
	});
});
server.on("error", async e => {
	if (e.code === "EADDRINUSE") {
		const running = await fetch(`http://127.0.0.1:${port}/launcher-ping`).then(r => r.text()).catch(() => "");
		if (running === "noname-launcher") {
			console.log("无名杀已经在运行，直接打开游戏页面。");
			return openBrowser();
		}
		console.error(`端口 ${port} 被其他程序占用，请先关闭那个程序再试。`);
	} else {
		console.error("启动失败：", e.message);
	}
	process.exitCode = 1;
});
server.listen(port, "127.0.0.1", () => {
	console.log(`无名杀已启动：${home}/start`);
	console.log("玩的时候不要关闭这个窗口，关闭窗口就会停止游戏服务。");
	openBrowser();
});
