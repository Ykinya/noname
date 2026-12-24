// 慢网络下打开网站到进入大厅：多久、下载多少、多少个请求。分第一次、第二次、打完一局重载。
// 用法：node pageload.mjs <release 目录> [--webp 目录] [--cache off] [--kbps 900] [--rtt 60] [--list 1]
//   --cache off   不启用代码缓存，用来和以前对照
// 限速和计数都在网络连接这一层做：浏览器自带的限速管不到缓存程序发出的下载。
// 正式入口用 HTTP/2，这里是 HTTP/1.1（同时 6 个连接），所以请求多的情况会比实际慢一些
import net from "node:net";
import path from "node:path";
import { createAccounts } from "../../online/accounts.ts";
import { createGateway } from "../../online/gateway.ts";
import { launch } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const [release, ...rest] = process.argv.slice(2);
const args = Object.fromEntries(rest.join(" ").split("--").filter(Boolean).map(s => s.trim().split(/\s+/)));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const accounts = createAccounts(":memory:");
await accounts.createUser("tester", "tester-pass");
const gateway = createGateway({ port: 0 });
const site = await createSite({ code: path.join(release, "www"), media: process.env.GAME_DIR, gatewayPort: await gateway.start(), accounts, webp: args.webp, release: true, pack: path.join(release, "app/pack"), refuse: pathname => args.cache === "off" && /^\/online\/(sw\.js|version|pack|common-media\.json)$/.test(pathname) });

// ── 慢网络：所有连接共用一条下行带宽，每个方向各延迟半个往返 ──
const rate = Number(args.kbps ?? 900) * 1024, half = Number(args.rtt ?? 60) / 2;
let free = 0, bytes = 0, last = 0;
const link = net.createServer(client => {
	const upstream = net.connect(site.port, "127.0.0.1");
	// 每个方向一条队伍，到时间才发，绝不乱序
	const queue = target => {
		let tail = Promise.resolve();
		return (at, act) => (tail = tail.then(() => sleep(Math.max(0, at - performance.now()))).then(() => target.writable && act()));
	};
	const up = queue(upstream), down = queue(client);
	client.on("data", data => up(performance.now() + half, () => upstream.write(data)));
	upstream.on("data", data => {
		upstream.pause();
		const now = performance.now();
		free = Math.max(free, now) + (data.length / rate) * 1000;
		bytes += data.length;
		last = free;
		setTimeout(() => upstream.resume(), Math.max(0, free - now - 20));
		down(free + half, () => client.write(data));
	});
	client.on("error", () => {}).on("close", () => upstream.destroy());
	upstream.on("error", () => {}).on("close", () => down(0, () => client.end()));
});
await new Promise(resolve => link.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${link.address().port}`;

const page = await launch({ width: 1280, height: 720 });
page.onDialog = text => !/邀请链接/.test(text);
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 110_000).unref();
const js = async expression => (await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
const kind = p => (/\.(woff2?|ttf)$/.test(p) ? "字体" : /\.(mp3|ogg|wav)$/.test(p) ? "声音" : /\.(png|jpe?g|gif|webp|svg)$/.test(p) ? "图片" : "代码和接口");
const visit = async (name, action) => {
	site.log.length = 0;
	bytes = 0;
	const begin = Date.now();
	await action();
	await page.until("game.onlinehall && ui.rooms", "进大厅", 90_000);
	const seconds = (Date.now() - begin) / 1000, MB = bytes / 1048576, kinds = {};
	for (const p of site.log) kinds[kind(p)] = (kinds[kind(p)] ?? 0) + 1;
	if (args.list) console.log([...new Set(site.log)].join("\n"));
	console.log(`${name}：${seconds.toFixed(1)} 秒，${MB.toFixed(1)} MB，${site.log.length} 个请求 ${JSON.stringify(kinds)}`);
	// 等剩下的（字体、预取的图片）下完，再测下一次
	for (const end = Date.now() + 25_000; Date.now() < end && performance.now() - last < 2500; ) await sleep(250);
	console.log(`　　之后在后台又下载了 ${(bytes / 1048576 - MB).toFixed(1)} MB`);
};
await page.goto(base + "/login");
while (!(await js("location.pathname === '/login' && !document.getElementById('submit').disabled").catch(() => false))) await sleep(100);
await visit("第一次打开", () => js("(document.querySelector('[name=name]').value = 'tester', document.querySelector('[name=password]').value = 'tester-pass', document.getElementById('submit').click())"));
await visit("第二次打开", () => page.goto(base + "/"));
await visit("打完一局重载", () => js("sessionStorage.setItem('noname_online_rejoin', '1'), localStorage.setItem('noname_0.9_directstart', 'true'), setTimeout(() => location.reload(), 0)"));
const errors = page.errors.filter(e => !/Spine/.test(e));
if (errors.length) console.log("报错", errors.slice(0, 5));
await page.close();
process.exit(0);
