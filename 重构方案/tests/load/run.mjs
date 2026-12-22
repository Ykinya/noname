// 压测网关：默认 10 个房间，每间 8 人，随机断网。检查每条消息不丢、不重、不乱序，统计恢复成功率、延迟和网关内存。
// 用法：node run.mjs [--rooms 10] [--players 8] [--minutes 2] [--rate 5] [--drop 30] [--report 文件]
//   rate：每个房间每秒广播几条；drop：每人平均多少秒断一次网
//   消息内容取自真实 8 人局的录制 trace.json.gz（由 online/e2e.mjs play --trace 生成）。
//   模拟的是网络和协议；不运行游戏本身，所以不反映浏览器性能。
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import zlib from "node:zlib";

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map(s => s.trim().split(/\s+/)));
const ROOMS = Number(args.rooms ?? 10), PLAYERS = Number(args.players ?? 8), MINUTES = Number(args.minutes ?? 2), RATE = Number(args.rate ?? 5), DROP = Number(args.drop ?? 30);
const trace = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(import.meta.dirname, "trace.json.gz"))));

// 最少的浏览器环境，运行的是发给玩家的同一份 client.ts
const target = () => Object.assign(new EventTarget(), { visibilityState: "visible" });
globalThis.document = Object.assign(target(), { body: { appendChild() {} }, createElement: () => ({ style: {}, setAttribute() {}, remove() {}, textContent: "" }) });
globalThis.window = Object.assign(target(), { setTimeout, setInterval });
globalThis.sessionStorage = { setItem() {} };
document.setMaxListeners?.(0);
(await import("node:events")).setMaxListeners(0, document, window);
const { WebSocket: NodeWS } = await import("../../online/node_modules/ws/wrapper.mjs");
globalThis.WebSocket = class extends NodeWS {
	constructor(url) {
		super(url);
		this.on("error", () => {});
	}
};
const { createOnlineSocket } = await import("../../online/client.ts");

const gateway = fork(path.join(import.meta.dirname, "gateway-process.mjs"), [JSON.stringify({ maxSessions: 1000 })], { env: { ...process.env, NODE_NO_WARNINGS: "1" } });
const samples = [];
const port = await new Promise(resolve => gateway.on("message", m => (m.port ? resolve(m.port) : samples.push(m))));
gateway.on("exit", code => (console.log("网关进程退出", code), process.exit(1)));

/** 每人一条可以断开、可以假死的线路 */
async function line() {
	const pairs = new Set(), state = { down: false };
	const server = net.createServer(client => {
		if (state.down) return client.destroy();
		const up = net.connect(port, "127.0.0.1"), pair = Object.assign([client, up], { frozen: false });
		pairs.add(pair);
		for (const [a, b] of [[client, up], [up, client]]) {
			a.on("data", d => !pair.frozen && b.write(d));
			a.on("error", () => {});
			a.on("close", () => (pair.frozen || b.destroy(), pairs.delete(pair)));
		}
	});
	await new Promise(r => server.listen(0, "127.0.0.1", r));
	return {
		port: server.address().port,
		cut: () => ((state.down = true), pairs.forEach(p => p.forEach(s => s.destroy()))),
		freeze: () => ((state.down = true), pairs.forEach(p => (p.frozen = true))),
		restore: () => (state.down = false),
		close: () => (pairs.forEach(p => p.forEach(s => s.destroy())), server.close()),
	};
}
const until = async (test, what, ms = 20_000) => {
	for (const end = Date.now() + ms; !test(); await sleep(10)) if (Date.now() > end) throw new Error("等待超时：" + what);
};

const totals = { drops: 0, resumed: 0, lost: 0, down: 0, up: 0, errors: [] }, latencies = [], recoveries = [];
async function player(key) {
	const p = { key, line: await line(), got: new Map(), closed: null, next: 0, sent: 0 };
	p.ws = createOnlineSocket(`ws://127.0.0.1:${p.line.port}/lobby`, { isAuto: () => false, toggleAuto() {} });
	p.ws.onclose = e => (p.closed = e.reason ?? "closed");
	p.ws.onmessage = e => {
		if (e.data.startsWith('["#",')) {
			// 房主广播：序号必须恰好递增
			const [, n, at] = JSON.parse(e.data.slice(0, e.data.indexOf(",\"") >= 0 ? e.data.indexOf(",\"") : undefined) + "]");
			if (n !== p.next) totals.errors.push(`${key} 应收到 ${p.next}，实际 ${n}`);
			p.next = n + 1;
			totals.down++;
			// 只统计发出和收到时双方网络都正常的消息；断网期间的补发另算
			if (!p.dropping && !p.host?.dropping && at > Math.max(p.steadyAt ?? 0, p.host?.steadyAt ?? 0)) latencies.push(Date.now() - at);
			return;
		}
		const m = JSON.parse(e.data);
		p.got.set(m[0], m);
		if (m[0] === "roomlist") p.say("server", "key", [key, "v"]);
		if (m[0] === "onconnection") p.members.push(m[1]);
		if (m[0] === "onmessage") {
			const [, n] = JSON.parse(m[2]), at = p.replies.get(m[1]) ?? 0;
			if (n !== at) totals.errors.push(`房主 ${key} 应收到 ${m[1]} 的第 ${at} 条，实际 ${n}`);
			p.replies.set(m[1], n + 1);
			totals.up++;
		}
		if (m[0] === "onclose") totals.errors.push(`${key} 的成员 ${m[1]} 掉线`);
	};
	p.say = (...a) => p.ws.send(JSON.stringify(a));
	p.members = [];
	p.replies = new Map();
	await until(() => p.got.has("roomlist"), key + " 进大厅");
	return p;
}

const all = [], rooms = [];
for (let r = 0; r < ROOMS; r++) {
	const [host, ...members] = await Promise.all(Array.from({ length: PLAYERS }, (_, i) => player(`房间${r}-${i}`)));
	host.say("server", "create", host.key, "房主", "caocao");
	await until(() => host.got.has("createroom"), "建房");
	host.say("server", "config", { observe: false, mode: "identity", number: PLAYERS });
	const id = host.got.get("createroom")[1];
	for (const m of members) {
		await sleep(20);
		m.say("server", "enter", id, "成员", "liubei");
	}
	await until(() => host.members.length === PLAYERS - 1, "全员进房");
	host.say("server", "config", { observe: false, mode: "identity", number: PLAYERS, gameStarted: true });
	members.forEach(m => (m.host = host));
	rooms.push({ host, members, n: 0 });
	all.push(host, ...members);
}
console.log(`${ROOMS} 个房间，共 ${all.length} 人已就绪`);

const end = Date.now() + MINUTES * 60_000;
let running = true;
/** 泊松间隔 */
const wait = mean => sleep(-Math.log(1 - Math.random()) * mean * 1000);
const tasks = [];
for (const room of rooms) {
	tasks.push((async () => {
		for (let i = Math.floor(Math.random() * trace.length); running; i++) {
			await wait(1 / RATE);
			// 内容照抄录制，只在最前面加上序号和发出时间
			const body = trace[i % trace.length];
			room.host.ws.cast(room.host.members, `["#",${room.n++},${Date.now()},${body.slice(1)}`);
		}
	})());
	for (const m of room.members) tasks.push((async () => {
		while (running) {
			await wait(2);
			m.say("result", m.sent++);
		}
	})());
}
for (const p of all) tasks.push((async () => {
	while (running) {
		await wait(DROP);
		if (!running || Date.now() > end - 15_000) return;
		// 多数是一闪而过，少数长达 20 秒；五次里有一次是“连着但不通”
		const seconds = Math.random() < 0.8 ? Math.random() * 2 : 2 + Math.random() * 18;
		p.dropping = true;
		totals.drops++;
		// 假死的线路要等客户端自己发现并换一条新连接，才算恢复
		const before = p.ws.socket;
		Math.random() < 0.2 ? p.line.freeze() : p.line.cut();
		await sleep(seconds * 1000);
		p.line.restore();
		const from = Date.now();
		const back = () => p.ws.linked && p.ws.socket !== before;
		while (!back() && !p.closed && Date.now() - from < 60_000) await sleep(20);
		if (back()) totals.resumed++, recoveries.push(Date.now() - from);
		else totals.lost++;
		p.dropping = false;
		p.steadyAt = Date.now() + 500;
	}
})());

const mb = n => (n / 1048576).toFixed(0);
while (Date.now() < end) {
	await sleep(Math.min(60_000, Math.max(1000, end - Date.now())));
	const recent = samples.slice(-60);
	console.log(`剩 ${((end - Date.now()) / 60_000).toFixed(0)} 分：断网 ${totals.drops}，恢复 ${totals.resumed}，下行 ${totals.down}，错误 ${totals.errors.length}，网关内存 ${mb(Math.max(...recent.map(s => s.rss)))} MB`);
}
running = false;
await Promise.all(tasks);
// 等所有补发到齐
await until(() => all.every(p => p.closed || p.ws.linked) && rooms.every(r => r.members.every(m => m.closed || m.next === r.n) && r.members.every((m, i) => m.closed || r.host.replies.get(r.host.members[i]) !== undefined)), "补发到齐", 40_000).catch(e => totals.errors.push(e.message));
await sleep(1000);

for (const { host, members, n } of rooms) {
	for (const m of members) if (m.next !== n) totals.errors.push(`${m.key} 收到 ${m.next}/${n}`);
	const answered = [...host.replies.values()].reduce((a, b) => a + b, 0), said = members.reduce((a, m) => a + m.sent, 0);
	if (answered !== said) totals.errors.push(`${host.key} 收到回应 ${answered}/${said}`);
}
latencies.sort((a, b) => a - b);
recoveries.sort((a, b) => a - b);
const at = (q, list = latencies) => list[Math.floor((list.length - 1) * q)];
const rss = samples.map(s => s.rss), half = Math.floor(rss.length / 2);
const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
const report = {
	规模: `${ROOMS} 个房间 × ${PLAYERS} 人，${MINUTES} 分钟`,
	消息: { 下行送达: totals.down, 上行送达: totals.up, 丢失重复乱序: totals.errors.length },
	断网: { 次数: totals.drops, 恢复: totals.resumed, 失败: totals.lost, 成功率: totals.drops ? `${((totals.resumed / totals.drops) * 100).toFixed(2)}%` : "—" },
	网络通了之后多久恢复毫秒: { 中位: at(0.5, recoveries), p95: at(0.95, recoveries), 最大: at(1, recoveries) },
	延迟毫秒: { 中位: at(0.5), p99: at(0.99), 最大: at(1) },
	网关: { 内存峰值MB: mb(Math.max(...rss)), 前半段平均MB: mb(mean(rss.slice(0, half))), 后半段平均MB: mb(mean(rss.slice(half))), 平均CPU: `${(mean(samples.map(s => s.cpu)) * 100).toFixed(1)}%`, 最长卡顿毫秒: Math.max(...samples.map(s => s.lag)).toFixed(0) },
};
console.log(JSON.stringify(report, null, "  "));
[...new Set(totals.errors)].slice(0, 10).forEach(e => console.log("✖", e));
if (args.report) fs.writeFileSync(args.report, JSON.stringify(report, null, "\t"));
gateway.removeAllListeners("exit");
gateway.disconnect();
process.exit(totals.errors.length || totals.lost ? 1 : 0);
