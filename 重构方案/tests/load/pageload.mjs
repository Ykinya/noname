// 打开网站到进入大厅，下载了什么、多大、多久。模拟慢网络，分“第一次”和“第二次”。
// 用法：node pageload.mjs <release 目录> [--webp 目录] [--kbps 900] [--rtt 60] [--list 20]
// 代码按 Brotli 压缩后的大小算，和正式入口一致
import fs from "node:fs";
import http from "node:http";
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
const site = await createSite({ code: path.join(release, "www"), media: process.env.GAME_DIR, gatewayPort: await gateway.start(), accounts, webp: args.webp, release: true });
const page = await launch({ width: 1280, height: 720 });
page.onDialog = text => !/邀请链接/.test(text);
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 200_000).unref();
await page.send("Network.enable");
const js = async expression => (await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
let requests = new Map();
page.onEvent = m => {
	if (m.method === "Network.requestWillBeSent") requests.set(m.params.requestId, { url: m.params.request.url, at: m.params.timestamp, bytes: 0 });
	const entry = requests.get(m.params?.requestId);
	if (!entry) return;
	if (m.method === "Network.responseReceived") Object.assign(entry, { status: m.params.response.status, cached: m.params.response.fromDiskCache || m.params.response.fromServiceWorker || m.params.response.fromPrefetchCache });
	if (m.method === "Network.requestServedFromCache") entry.cached = true;
	if (m.method === "Network.loadingFinished") Object.assign(entry, { bytes: m.params.encodedDataLength, end: m.params.timestamp });
};
const kind = url => {
	const p = decodeURIComponent(new URL(url).pathname);
	if (/\.(woff2?|ttf)$/.test(p)) return "字体";
	if (/\.(mp3|ogg|wav)$/.test(p)) return "声音";
	if (/\/image\/background\//.test(p)) return "背景图";
	if (/\/image\/(character|card)\//.test(p)) return "武将和卡牌图";
	if (/\.(png|jpe?g|gif|webp|svg)$/.test(p)) return "界面图片";
	if (/\.(skel|atlas|json)$/.test(p) && /assets|animation|spine/i.test(p)) return "动画";
	return "代码";
};
const report = (name, seconds) => {
	const table = {};
	for (const r of requests.values()) {
		if (r.url.startsWith("data:") || r.url.startsWith("blob:")) continue;
		const row = (table[kind(r.url)] ??= { 请求: 0, 走网络: 0, KB: 0 });
		row.请求++;
		if (!r.cached) row.走网络++;
		row.KB += r.cached ? 0 : r.bytes / 1024;
	}
	const total = Object.values(table).reduce((n, r) => n + r.KB, 0), net = Object.values(table).reduce((n, r) => n + r.走网络, 0);
	console.log(`\n${name}：${seconds.toFixed(1)} 秒，下载 ${(total / 1024).toFixed(2)} MB，走网络的请求 ${net} 个`);
	for (const [k, r] of Object.entries(table).sort((a, b) => b[1].KB - a[1].KB)) console.log(`  ${k.padEnd(8, "　")} ${String(r.请求).padStart(4)} 个，走网络 ${String(r.走网络).padStart(4)}，${r.KB.toFixed(0)} KB`);
	if (args.list) [...requests.values()].filter(r => !r.cached).sort((a, b) => b.bytes - a.bytes).slice(0, Number(args.list)).forEach(r => console.log(`    ${(r.bytes / 1024).toFixed(0).padStart(6)} KB  ${decodeURIComponent(new URL(r.url).pathname)}`));
	return { seconds, MB: total / 1024, net };
};
const kbps = Number(args.kbps ?? 900) * 1024;
await page.send("Network.emulateNetworkConditions", { offline: false, latency: Number(args.rtt ?? 60), downloadThroughput: kbps, uploadThroughput: kbps, connectionType: "wifi" });
const visit = async (name, action) => {
	requests = new Map();
	const begin = Date.now();
	await action();
	await page.until("game.onlinehall && ui.rooms", "进大厅", 120_000);
	const seconds = (Date.now() - begin) / 1000;
	await sleep(Number(args.settle ?? 4000));
	return report(name, seconds);
};
await page.goto(site.url + "/login");
for (;;) {
	if (await js("location.pathname === '/login' && !!document.getElementById('form')").catch(() => false)) break;
	await sleep(100);
}
const first = await visit("第一次打开", () => js("(document.querySelector('[name=name]').value = 'tester', document.querySelector('[name=password]').value = 'tester-pass', document.getElementById('submit').click())"));
const second = await visit("第二次打开", () => page.goto(site.url + "/"));
const reload = await visit("打完一局重载", () => js("sessionStorage.setItem('noname_online_rejoin', '1'), setTimeout(() => location.reload(), 0)"));
console.log("\n" + JSON.stringify({ first, second, reload }));
const errors = page.errors.filter(e => !/Spine/.test(e));
if (errors.length) console.log("报错", errors.slice(0, 5));
await page.close();
site.close();
await gateway.stop();
process.exit(0);
