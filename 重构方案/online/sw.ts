/**
 * 浏览器里的代码缓存。同一版本的代码只下载一次，以后打开、打完一局重载，都直接从本机读，不再逐个向服务器核对。
 *
 * 安全措施：
 *   · 版本号写在自己的网址里，换版本就是换一份全新的缓存，旧的整个删掉，不会新旧混用；
 *   · 每次进游戏都核对服务器的版本，不一致就回起始页换新的；
 *   · 网页本身、账号、登录一律不缓存；
 *   · 图片和声音不归它管，照常走浏览器自己的长期缓存；
 *   · 只在 HTTPS 或本机地址上可用。用不了时一切照旧，只是没有加速。
 */
declare const self: any;

const VERSION = new URL(self.location.href).searchParams.get("v") ?? "";
const PREFIX = "noname-code-", CACHE = PREFIX + VERSION;
/** 只读文件接口的回答在同一版本里也不会变 */
const FILES = /^\/(checkFile|getFileList|readFile)$/;
const CODE = /\.(js|mjs|css|json|html|svg|atlas|skel|txt)$/;
const FONT = /\.(woff2?|ttf|otf)$/;
/** 内容随时会变，或关系到登录 */
const NEVER = /^\/(login|admin|start|healthz|account\/|online\/(version|pack|sw\.js)$)/;

let opened: Promise<Cache> | undefined;
const store = () => (opened ??= caches.open(CACHE));

let busy = 0, quietSince = Date.now();
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** 代码都下完了再下载字体：字体一个就有几兆，会和代码抢带宽。等待期间先用系统字体显示 */
async function whenQuiet(): Promise<void> {
	for (const end = Date.now() + 25_000; Date.now() < end && (busy > 0 || Date.now() - quietSince < 1_500); ) await sleep(200);
}

async function cached(request: Request, key: string, event: any, font: boolean): Promise<Response> {
	const cache = await store().catch(() => null), hit = await cache?.match(key, { ignoreVary: true });
	if (hit) return hit;
	if (font) await whenQuiet();
	else busy++;
	try {
		// 存进新版本缓存的必须是服务器上现在的内容，不能是浏览器自己缓存里的旧文件。字体不随版本变，不用核对
		const response = await fetch(request, font ? {} : { cache: "no-cache" });
		if (cache && response.ok && response.type === "basic" && !response.redirected && response.status === 200) {
			// 存不下（空间满了）也不影响使用
			event.waitUntil(cache.put(key, response.clone()).catch(() => {}));
		}
		return response;
	} finally {
		if (!font && --busy === 0) quietSince = Date.now();
	}
}

async function enterGame(request: Request): Promise<Response> {
	const [page, latest] = await Promise.all([
		fetch(request),
		fetch("/online/version", { cache: "no-store" }).then(
			response => (response.ok ? response.text() : VERSION),
			() => VERSION
		),
	]);
	return latest === VERSION ? page : Response.redirect("/", 302);
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event: any) =>
	event.waitUntil(
		(async () => {
			for (const name of await caches.keys()) if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
			await self.clients.claim();
		})()
	)
);
self.addEventListener("fetch", (event: any) => {
	const request: Request = event.request, url = new URL(request.url);
	if (request.method !== "GET" || url.origin !== self.location.origin) return;
	if (request.mode === "navigate") {
		if (url.pathname === "/" && url.searchParams.get("play") === "1") event.respondWith(enterGame(request));
		return;
	}
	const path = decodeURIComponent(url.pathname);
	if (NEVER.test(path) || request.headers.has("range")) return;
	const font = FONT.test(path);
	// 有的样式表网址后面带着版本参数，内容是同一份；文件接口的参数则决定内容，要保留
	if (font || CODE.test(path)) event.respondWith(cached(request, url.origin + url.pathname, event, font));
	else if (FILES.test(path)) event.respondWith(cached(request, request.url, event, false));
});
