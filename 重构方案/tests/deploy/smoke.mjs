// 上线检查：对一个已经跑起来的网址，核对入口规则，再用真实浏览器进游戏、连上联机大厅。
// 用法：node smoke.mjs <网址> [联机路径]
//   SMOKE_AUTH=用户名:密码   需要登录的站点。只从环境变量读，不会输出
//   SMOKE_LOGIN=账号:密码    启用了账号系统的站点。同样只从环境变量读
//   SMOKE_JPG=/image/x.jpg   已知存在 WebP 版本的图，用来核对图片规则
//   SMOKE_INSECURE=1         自签名证书（演练用）
//   SMOKE_LAN=1              浏览器改用 http://noname.test 打开，和局域网玩家一样没有 HTTPS，也不算本机
import { patchedPaths } from "../../online/engine-patches.mjs";
import { launch, prepare } from "../lib/browser.mjs";

const [base, lobby = "/lobby"] = process.argv.slice(2);
const { SMOKE_AUTH, SMOKE_LOGIN, SMOKE_JPG, SMOKE_INSECURE, SMOKE_LAN } = process.env;
if (!base) throw new Error("用法：node smoke.mjs <网址> [联机路径]");
if (SMOKE_INSECURE) process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
let authorization = SMOKE_AUTH && { Authorization: "Basic " + Buffer.from(SMOKE_AUTH).toString("base64") }, session;
const get = (url, headers = {}, options = {}) => fetch(base + encodeURI(url), { redirect: "manual", ...options, headers: { ...authorization, ...headers } });

let bad = 0;
const check = async (name, test) => {
	try {
		const result = await test();
		if (result !== true) throw new Error(result === false ? "结果不对" : String(result));
		console.log(`✔ ${name}`);
	} catch (e) {
		bad++;
		console.log(`✖ ${name}：${e.message.split("\n").slice(0, 6).join("\n    ")}`);
	}
};
const same = (a, b) => a === b || `预期 ${b}，实际 ${a}`;

if (SMOKE_AUTH) await check("没登录时拒绝访问", async () => same((await fetch(base + "/", { redirect: "manual" })).status, 401));
if (SMOKE_LOGIN) {
	await check("没登录时去登录页，其他一律拒绝", async () => {
		const page = await fetch(base + "/", { redirect: "manual", headers: { Accept: "text/html" } });
		if (page.status !== 302 || !/\/login$/.test(page.headers.get("location"))) return `首页返回 ${page.status}`;
		for (const path of ["/noname/ui/index.js", "/noname/game/index.js", "/readFile?fileName=index.html"]) if ((await fetch(base + path)).status !== 401) return `没登录也能打开 ${path}`;
		return true;
	});
	await check("登录", async () => {
		const [name, password] = SMOKE_LOGIN.split(":");
		const response = await fetch(base + "/account/login", { method: "POST", headers: { "Content-Type": "application/json", "X-Noname": "1" }, body: JSON.stringify({ name, password }) });
		session = response.headers.get("set-cookie")?.match(/noname_session=([\w-]+)/)?.[1];
		authorization = { Cookie: "noname_session=" + session };
		return response.ok && !!session;
	});
}
if (SMOKE_LOGIN)
	await check("好友推送能及时送到（没有被入口攒着不发）", async () => {
		const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 6000);
		const response = await get("/account/events", {}, { signal: controller.signal }), { value } = await response.body.getReader().read();
		clearTimeout(timer);
		controller.abort();
		return response.ok && /event: friends/.test(new TextDecoder().decode(value));
	});
await check("首页进入起始页", async () => /正在启动无名杀/.test(await (await get("/")).text()));
await check("?play=1 进入游戏页，且带预加载清单", async () => /rel="modulepreload"/.test(await (await get("/?play=1")).text()));
await check("代码发送预先压缩的版本", async () => same((await get("/noname/ui/index.js", { "Accept-Encoding": "br" })).headers.get("content-encoding"), "br"));
await check("代码每次确认更新", async () => same((await get("/noname/ui/index.js")).headers.get("cache-control"), "no-cache"));
await check(`${patchedPaths.length} 个补丁文件都由文件服务发送`, async () => {
	const wrong = [];
	for (const path of patchedPaths) {
		const response = await get(path);
		if (response.status !== 200 || !/^(W\/)?"[\w-]{27}/.test(response.headers.get("etag") ?? "")) wrong.push(`${path} ${response.status}`);
	}
	return wrong.length ? wrong.join("，") : true;
});
await check("断线恢复补丁已生效", async () => /createOnlineSocket/.test(await (await get("/noname/game/index.js")).text()));
await check("中文路径的扩展文件", async () => same((await get("/extension/十周年UI/src/styles/layout.css")).status, 200));
await check("扩展清单", async () => !!(await (await get("/online/extensions.json")).json()).extensions["十周年UI"]?.hash);
await check("不能读游戏目录以外的文件", async () => (await (await get("/readFile?fileName=../../../etc/passwd")).json()).success === false);
await check("不能写文件", async () => (await (await get("/writeFile", {}, { method: "POST", body: "{}" })).json()).success === false);
await check("代码缓存：版本号和缓存程序", async () => {
		const version = await (await get("/online/version")).text(), worker = await get("/online/sw.js?v=x");
		return /^[\w-]{16}$/.test(version) && worker.headers.get("service-worker-allowed") === "/";
	});
await check("启动包可用", async () => {
		const response = await get("/online/pack", { "Accept-Encoding": "br" }), [first, ...rest] = (await response.text()).trimEnd().split("\n");
		return response.status === 200 && JSON.parse(first).files === rest.length && rest.length > 400;
	});
await check("Service Worker 已关闭", async () => same((await get("/service-worker.js")).status, 404));
if (SMOKE_JPG) {
	await check("支持 WebP 的浏览器得到 WebP", async () => same((await get(SMOKE_JPG, { Accept: "image/webp,*/*" })).headers.get("content-type"), "image/webp"));
	await check("不支持的得到原图", async () => same((await get(SMOKE_JPG, { Accept: "image/jpeg" })).headers.get("content-type"), "image/jpeg"));
}

const page = await launch({ images: false, args: SMOKE_LAN ? ["--host-resolver-rules=MAP noname.test 127.0.0.1", "--no-proxy-server"] : [] }), visit = SMOKE_LAN ? base.replace(/\/\/[^:/]+/, "//noname.test") : base;
try {
	if (SMOKE_INSECURE) await page.send("Security.setIgnoreCertificateErrors", { ignore: true });
	if (session) await page.send("Network.setCookie", { name: "noname_session", value: session, url: visit });
	else if (authorization) {
		await page.send("Network.enable");
		await page.send("Network.setExtraHTTPHeaders", { headers: authorization });
	}
	page.onDialog = text => !/邀请链接/.test(text);
	await check("浏览器能开局（选将画面）", async () => {
		await prepare(page, visit, { mode: "identity" });
		await page.goto(`${visit}/?play=1`);
		await page.until("_status.imchoosing && window.decadeUI", "开局", 60_000);
		return true;
	});
	await check("浏览器能连上联机大厅", async () => {
		const address = visit.replace(/^http/, "ws") + lobby;
		await page.run(`localStorage.setItem(lib.configprefix + "directstart", true); await game.promises.saveConfig("connect_nickname", "上线检查"); await game.promises.saveConfig("last_ip", ${JSON.stringify(address)}); await game.promises.saveConfig("mode", "connect");`);
		await page.goto(`${visit}/?play=1`);
		await page.until("lib.config.mode === 'connect' && ui.ipbutton", "联机页面", 60_000);
		await page.run("setTimeout(() => ui.ipbutton.dispatchEvent(new MouseEvent('click')), 0)");
		await page.until("game.onlinehall && ui.rooms", "大厅", 30_000);
		return true;
	});
	await check("没有弹出报错窗口", async () => page.dialogs.find(d => /即时编译|错误|失败/.test(d)) ?? true);
} finally {
	await page.close();
}
console.log(bad ? `有 ${bad} 项没通过` : "全部通过");
process.exit(bad ? 1 : 0);
