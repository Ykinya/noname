// 测试用网站：和正式入口同样的转发规则，只监听本机。
// code 是要测试的游戏代码目录；media 是图片、音频所在的完整游戏目录（仓库里不存图片和音频）。
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { createFilesServer } from "../../deploy/files/server.mjs";

const TYPES = {
	".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".txt": "text/plain", ".md": "text/plain", ".atlas": "text/plain",
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".mp3": "audio/mpeg", ".woff2": "font/woff2", ".ttf": "font/ttf",
};
const isFile = file => fs.statSync(file, { throwIfNoEntry: false })?.isFile();

export async function createSite({ code, media = code, extensions = ["十周年UI"], gatewayPort, overlay = true, audio = false, tweakExtensions, webp, accounts, gatewayStatus, feedbackDir, release = false, version, refuse, pack }) {
	const roots = [path.resolve(code), path.resolve(media)];
	const files = createFilesServer({ root: roots[0], mediaRoot: roots[1], extensions, accounts, gatewayStatus, feedbackDir, version, pack });
	await new Promise(resolve => files.listen(0, "127.0.0.1", resolve));
	const filesPort = files.address().port;
	const link = { down: false, sockets: new Set() }, traffic = { up: 0, down: 0 };
	const log = [];
	const stats = { requests: 0, bytes: 0, missing: new Set() };

	const server = http.createServer((req, res) => {
		const url = new URL(req.url, "http://localhost");
		const pathname = decodeURIComponent(url.pathname);
		log.push(pathname);
		if (refuse?.(pathname)) return res.writeHead(503).end();
		const start = pathname === "/" && url.searchParams.get("play") !== "1";
		const viaFiles = start || /^\/(login|admin|account\/.*|start|checkFile|readFile|getFileList|writeFile|createDir|removeFile|removeDir|online\/.*)$/.test(pathname) || (overlay && files.handles(pathname));
		if (tweakExtensions && pathname === "/online/extensions.json") {
			// 测试用：改写扩展声明，模拟各种版本要求
			return void fetch(`http://127.0.0.1:${filesPort}${pathname}`)
				.then(r => r.json())
				.then(data => (tweakExtensions(data), res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data))));
		}
		if (viaFiles) {
			const forward = http.request({ port: filesPort, host: "127.0.0.1", path: start ? "/start" : req.url, method: req.method, headers: req.headers }, r => {
				res.writeHead(r.statusCode, r.headers);
				r.pipe(res);
			});
			forward.on("error", () => res.destroy());
			return void req.pipe(forward);
		}
		if (pathname === "/service-worker.js" || (!audio && pathname.endsWith(".mp3"))) return res.writeHead(404).end();
		// /__old/ 开头：明确要原版文件，供样式对照使用
		const old = pathname.startsWith("/__old/");
		const file = (old ? [roots[1]] : roots).map(root => path.join(root, old ? pathname.slice(6) : pathname === "/" ? "/index.html" : pathname)).find(f => roots.some(root => f.startsWith(root + path.sep)) && isFile(f));
		if (!file) {
			stats.missing.add(pathname);
			return res.writeHead(404).end();
		}
		// 与 Caddy、Nginx 配置相同的规则：浏览器支持且转换过的图存在，就发送 WebP
		const small = webp && /\.(jpe?g|png)$/.test(pathname) && /image\/webp/.test(req.headers.accept ?? "") ? path.join(path.resolve(webp), pathname + ".webp") : null;
		if (small && isFile(small)) {
			const { size } = fs.statSync(small);
			stats.webp = (stats.webp ?? 0) + size;
			stats.replaced = (stats.replaced ?? 0) + fs.statSync(file).size;
			res.writeHead(200, { "Content-Type": "image/webp", "Content-Length": size, "Cache-Control": "max-age=3600", Vary: "Accept" });
			return void fs.createReadStream(small).pipe(res);
		}
		// 与正式入口一致：代码发 Brotli 压缩版，每次用 ETag 核对；素材长期缓存
		if (release && isFile(file + ".br") && /\bbr\b/.test(req.headers["accept-encoding"] ?? "")) {
			const { size, mtimeMs } = fs.statSync(file + ".br"), etag = `"${size.toString(36)}-${Math.round(mtimeMs).toString(36)}"`;
			const headers = { "Content-Type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "Cache-Control": "no-cache", ETag: etag };
			if (req.headers["if-none-match"] === etag) return void res.writeHead(304, headers).end();
			res.writeHead(200, { ...headers, "Content-Encoding": "br", "Content-Length": size });
			return void fs.createReadStream(file + ".br").pipe(res);
		}
		const { size } = fs.statSync(file);
		stats.requests++;
		stats.bytes += size;
		res.writeHead(200, { "Content-Type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "Content-Length": size, "Cache-Control": "max-age=3600" });
		fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
	});
	// 联机连接在 TCP 层转发，便于制造断网
	server.on("upgrade", (req, socket, head) => {
		if (link.down || !gatewayPort) return socket.destroy();
		const upstream = net.connect(gatewayPort, "127.0.0.1", () => {
			upstream.write(`GET ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
			upstream.write(head);
			socket.on("data", d => (traffic.up += d.length));
			upstream.on("data", d => (traffic.down += d.length));
			socket.pipe(upstream).pipe(socket);
		});
		for (const s of [socket, upstream]) {
			link.sockets.add(s);
			s.on("error", () => {});
			s.on("close", () => {
				link.sockets.delete(s);
				socket.destroy();
				upstream.destroy();
			});
		}
	});
	server.keepAliveTimeout = 120_000; // 测试里别因为空闲断开连接，免得和新请求撞上
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	return {
		port: server.address().port,
		filesPort,
		url: `http://127.0.0.1:${server.address().port}`,
		stats,
		log,
		traffic,
		cut() {
			link.down = true;
			link.sockets.forEach(s => s.destroy());
		},
		restore: () => void (link.down = false),
		close() {
			link.sockets.forEach(s => s.destroy());
			for (const s of [server, files]) {
				s.close();
				s.closeAllConnections();
			}
		},
	};
}
