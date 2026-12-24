// 真实网络上的端到端测试：网关 + 浏览器替身（在 Node 里用最少的浏览器环境运行），中间隔一个能制造断网的代理。
import assert from "node:assert/strict";
import net from "node:net";
import { afterEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket as NodeWS, WebSocketServer } from "ws";
import { createGateway } from "../gateway.ts";
import { ReplayBuffer, VERSION_PARAM } from "../protocol.ts";

// ── 最少的浏览器环境 ──
const target = () => Object.assign(new EventTarget(), { visibilityState: "visible" });
globalThis.document = Object.assign(target(), {
	body: { appendChild() {} },
	createElement: () => ({ style: {}, setAttribute() {}, remove() {}, textContent: "" }),
});
globalThis.window = Object.assign(target(), { setTimeout, setInterval });
globalThis.sessionStorage = { data: {}, setItem(k, v) { this.data[k] = v; } };
const { createOnlineSocket, REJOIN_FLAG } = await import("../client.ts");

const cleanups = [];
afterEach(async () => {
	sessionStorage.data = {};
	for (const fn of cleanups.splice(0).reverse()) await fn();
});
const until = async (condition, what, ms = 4000) => {
	const start = Date.now();
	while (!condition()) {
		if (Date.now() - start > ms) assert.fail(`等待超时：${what}`);
		await sleep(5);
	}
};

async function gateway(options = {}) {
	const g = createGateway({ port: 0, heartbeatMs: 50, quietMs: 150, deadMs: 400, peerGraceMs: 1500, hostGraceMs: 1500, ...options });
	const port = await g.start();
	cleanups.push(() => g.stop());
	return port;
}

/** 可断网的 TCP 代理。cut：连接全部断开且拒绝新连接；freeze：连接还在，但数据不通 */
async function flakyNet(port) {
	const pairs = new Set(), all = new Set();
	const state = { down: false, frozen: false };
	const server = net.createServer(client => {
		if (state.down) return client.destroy();
		const up = net.connect(port, "127.0.0.1");
		const pair = [client, up];
		pairs.add(pair);
		pair.forEach(s => all.add(s));
		for (const [a, b] of [[client, up], [up, client]]) {
			a.on("data", d => !pair.frozen && b.write(d));
			a.on("error", () => {});
			a.on("close", () => { if (!pair.frozen) b.destroy(); pairs.delete(pair); });
		}
	});
	await new Promise(r => server.listen(0, "127.0.0.1", r));
	const cut = () => { state.down = true; for (const p of pairs) p.forEach(s => s.destroy()); };
	cleanups.push(() => { cut(); all.forEach(s => s.destroy()); server.close(); });
	return {
		port: server.address().port,
		cut,
		restore: () => { state.down = false; },
		blip: () => { cut(); state.down = false; },
		freezeExisting: () => { for (const p of pairs) p.frozen = true; },
	};
}

/** 模拟引擎的一端：收到 roomlist 后报上凭据 */
async function player(port, key, hooks = {}) {
	const p = { log: [], key, auto: false, toggles: 0, closed: null, opens: 0 };
	p.ws = createOnlineSocket(`ws://127.0.0.1:${port}/lobby`, { isAuto: () => p.auto, toggleAuto: () => { p.auto = !p.auto; p.toggles++; }, ...hooks });
	p.ws.onopen = () => p.opens++;
	p.ws.onclose = e => (p.closed = e);
	p.ws.onerror = () => (p.error = true);
	p.ws.onmessage = e => {
		const m = JSON.parse(e.data);
		p.log.push(m);
		if (m[0] === "roomlist") p.say("server", "key", [key, "v"]);
	};
	p.say = (...a) => p.ws.send(JSON.stringify(a));
	p.got = type => p.log.filter(m => m[0] === type);
	p.last = type => p.got(type).at(-1);
	cleanups.push(() => p.ws.close());
	await until(() => p.last("roomlist") || p.closed, "roomlist");
	return p;
}

/** 旧版客户端 */
async function legacy(port, key) {
	const p = { log: [] };
	p.ws = new NodeWS(`ws://127.0.0.1:${port}/lobby`);
	p.ws.on("message", d => {
		const text = d.toString();
		if (text === "heartbeat") return p.ws.send("heartbeat");
		p.log.push(JSON.parse(text));
	});
	p.ws.on("close", () => (p.closed = true));
	p.say = (...a) => p.ws.send(JSON.stringify(a));
	p.got = type => p.log.filter(m => m[0] === type);
	p.last = type => p.got(type).at(-1);
	cleanups.push(() => p.ws.terminate());
	await until(() => p.last("roomlist"), "roomlist");
	p.say("server", "key", [key, "v"]);
	return p;
}

async function room(host, members, config = {}) {
	host.say("server", "create", host.key, "房主", "caocao");
	await until(() => host.last("createroom"), "createroom");
	host.say("server", "config", { observe: false, ...config });
	const id = host.last("createroom")[1];
	for (const m of members) {
		const n = host.got("onconnection").length;
		await until(() => m.last("updaterooms")?.[1].some(r => r[4] === id), "房间出现在列表里");
		m.say("server", "enter", id, "成员", "liubei");
		await until(() => host.got("onconnection").length > n, "onconnection");
		m.connId = host.last("onconnection")[1];
	}
	return id;
}
const toMember = (host, m, ...msg) => host.say("server", "send", m.connId, JSON.stringify(msg));

test("重放缓冲：补发、确认、超出上限", () => {
	const b = new ReplayBuffer(3, 100);
	for (const p of ["a", "b", "c"]) b.push(p);
	assert.deepEqual(b.since(1).map(f => f.p), ["b", "c"]);
	assert.deepEqual(b.since(3), []);
	b.push("d");
	assert.equal(b.since(0), null, "最早的已丢弃");
	assert.equal(b.since(5), null, "序号超前");
	b.ack(4);
	assert.deepEqual(b.since(4), []);
	assert.equal(b.since(3), null);
	b.push("x".repeat(200));
	assert.equal(b.since(4), null, "单条就超过上限");
});

test("反复断网：双向消息不丢、不重、不乱序，引擎没有感知", async () => {
	// 断得比重连还密，退避重试会累积到 2 秒，保留时间要留够
	const port = await gateway({ peerGraceMs: 8000, hostGraceMs: 8000 });
	const hostNet = await flakyNet(port), memberNet = await flakyNet(port);
	const host = await player(hostNet.port, "HOST"), m = await player(memberNet.port, "MEMBER");
	await room(host, [m]);
	const N = 400;
	for (let i = 0; i < N; i++) {
		toMember(host, m, "down", i);
		m.say("up", i);
		if (i % 20 === 10) memberNet.blip();
		if (i % 50 === 25) hostNet.blip();
		if (i % 5 === 0) await sleep(4);
	}
	await until(() => m.got("down").length >= N && host.got("onmessage").length >= N, "全部送达", 25000);
	await sleep(100);
	const expected = Array.from({ length: N }, (_, i) => i);
	assert.deepEqual(m.got("down").map(x => x[1]), expected);
	assert.deepEqual(host.got("onmessage").map(x => JSON.parse(x[2])[1]), expected);
	assert.equal(m.closed ?? host.closed, null);
	assert.deepEqual([m.opens, host.opens, host.got("onclose").length], [1, 1, 0]);
});

test("断网超过保留时间：房主收到离线，本人回来后走重载并标记自动重连", async () => {
	const port = await gateway({ peerGraceMs: 300 });
	const n = await flakyNet(port);
	const host = await player(port, "HOST"), m = await player(n.port, "MEMBER");
	await room(host, [m], { gameStarted: false });
	n.cut();
	await until(() => host.last("onclose"), "onclose");
	assert.equal(host.last("onclose")[1], m.connId);
	assert.equal(m.closed, null, "网络没恢复前不重载，否则会打开浏览器的错误页");
	n.restore();
	await until(() => m.closed, "onclose");
	assert.equal(m.closed.reason, "resume-failed");
	assert.equal(sessionStorage.data[REJOIN_FLAG], "1");
});

test("短暂断网时房主收到状态变化，但不会收到离线", async () => {
	const port = await gateway();
	const n = await flakyNet(port);
	const host = await player(port, "HOST"), m = await player(n.port, "MEMBER");
	await room(host, [m]);
	const asked = Date.now();
	assert.equal(host.ws.holdFor(m.connId, asked, 1000), 0, "在线时不延长");
	n.cut();
	await until(() => host.ws.holdFor(m.connId, asked, 1000) === 1000, "断线期间继续等");
	n.restore();
	await until(() => m.ws.linked, "恢复", 8000);
	await until(() => { const h = host.ws.holdFor(m.connId, asked, 60000); return h > 58000 && h <= 60000; }, "恢复后重新计时");
	assert.equal(host.ws.holdFor(m.connId, Date.now() + 5, 1000), 0, "恢复之后的新问题正常计时");
	assert.equal(host.got("onclose").length, 0);
});

test("网络假死（连接还在但不通）也能发现并恢复", async () => {
	const port = await gateway({ peerGraceMs: 8000 });
	const n = await flakyNet(port);
	const host = await player(port, "HOST"), m = await player(n.port, "MEMBER");
	await room(host, [m]);
	n.freezeExisting();
	await until(() => host.ws.holdFor(m.connId, 0, 1000) === 1000, "发现假死");
	toMember(host, m, "while-frozen");
	await until(() => m.last("while-frozen"), "恢复后补发", 8000);
	assert.equal(m.closed, null);
});

test("房主断网：房间保留；到期后解散", async () => {
	const port = await gateway({ hostGraceMs: 2500 });
	const n = await flakyNet(port);
	const host = await player(n.port, "HOST"), m = await player(port, "MEMBER");
	await room(host, [m]);
	n.cut();
	await sleep(250);
	m.say("up", 1);
	assert.equal(m.got("selfclose").length, 0);
	n.restore();
	await until(() => host.last("onmessage"), "房主恢复后收到期间的消息");
	n.cut();
	await until(() => m.last("selfclose"), "解散");
});

test("开局后刷新页面：不允许旁观的房间也能回来，且旧连接先结清", async () => {
	const port = await gateway();
	const host = await player(port, "HOST"), m = await player(port, "MEMBER");
	const id = await room(host, [m]);
	host.say("server", "config", { observe: false, gameStarted: true });
	const again = await player(port, "MEMBER"); // 旧页面的连接还没断
	again.say("server", "enter", id, "成员", "liubei");
	await until(() => host.got("onconnection").length === 2, "再次进入");
	assert.deepEqual(host.log.filter(x => ["onconnection", "onclose"].includes(x[0])).map(x => x[0]), ["onconnection", "onclose", "onconnection"]);
	await until(() => m.closed, "旧页面关闭");
	assert.equal(sessionStorage.data[REJOIN_FLAG], undefined, "被自己的新页面取代，不应再抢回来");
	const stranger = await player(port, "OTHER");
	stranger.say("server", "enter", id, "路人", "x");
	await until(() => stranger.last("enterroomfailed"), "陌生人被拒");
});

test("主动离开立即生效，不占座位", async () => {
	const port = await gateway({ peerGraceMs: 60000 });
	const host = await player(port, "HOST"), m = await player(port, "MEMBER");
	await room(host, [m]);
	const leaving = Object.assign(new Event("pagehide"), { persisted: false });
	m.ws.leave(leaving);
	await until(() => host.last("onclose"), "onclose", 500);
	await sleep(20);
	assert.equal(m.closed, null, "离开页面时不触发引擎的 onclose");
});

test("房主断开超时玩家：开局后自动重连，开局前（踢人）不重连", async () => {
	const port = await gateway();
	const host = await player(port, "HOST"), kicked = await player(port, "A"), late = await player(port, "B");
	await room(host, [kicked, late]);
	host.say("server", "close", kicked.connId);
	await until(() => kicked.closed, "踢出");
	assert.equal(sessionStorage.data[REJOIN_FLAG], undefined);
	host.say("server", "config", { gameStarted: true });
	host.say("server", "close", late.connId);
	await until(() => late.closed, "超时断开");
	assert.equal(sessionStorage.data[REJOIN_FLAG], "1");
	assert.equal(host.got("onclose").length, 2);
});

test("凭据不外泄；房间号为纯数字且不能反推；房主可凭房间号重开", async () => {
	const port = await gateway();
	const host = await player(port, "HOSTSECRET"), m = await player(port, "MEMBERSECRET");
	const spy = await player(port, "SPY"), old = await legacy(port, "OLDSECRET");
	host.say("server", "events", { utc: Date.now() + 1e6, day: 1, hour: 1, content: "约战", nickname: "n" }, "HOSTSECRET");
	await until(() => spy.last("updateevents")?.[1].length, "约战");
	m.say("server", "events", spy.last("updateevents")[1][0].id, "MEMBERSECRET", "join");
	const id = await room(host, [m]);
	await until(() => spy.last("updaterooms")[1].some(r => r[4] === id && r[3] === 2), "房间列表");
	await until(() => spy.last("updateevents")[1][0].members.length === 2, "加入约战");
	for (const viewer of [spy, m, old]) for (const secret of ["HOSTSECRET", "MEMBERSECRET", "SPY", "OLDSECRET"]) {
		if (viewer.key === secret || (viewer === old && secret === "OLDSECRET")) continue;
		assert.ok(!JSON.stringify(viewer.log).includes(secret), `泄露了 ${secret}`);
	}
	assert.match(id, /^\d+$/);
	assert.ok(host.got("updateevents").some(e => e[1][0]?.creator === "HOSTSECRET"), "本人能认出自己的约战");
	host.ws.close();
	await until(() => m.last("selfclose"), "解散");
	const again = await player(port, "HOSTSECRET");
	again.say("server", "enter", id, "房主", "caocao");
	await until(() => again.last("createroom"), "重开");
	assert.equal(again.last("createroom")[1], id);
	spy.say("server", "enter", "123", "x", "x");
	await until(() => spy.last("enterroomfailed"), "不存在的房间");
});

test("伪造凭据不能接管会话", async () => {
	const port = await gateway();
	const host = await player(port, "HOST"), m = await player(port, "MEMBER");
	await room(host, [m]);
	const raw = new NodeWS(`ws://127.0.0.1:${port}/lobby?nv=2`);
	const frames = [];
	raw.on("message", d => frames.push(JSON.parse(d)));
	await until(() => frames[0]?.t === "hi", "hi");
	raw.send(JSON.stringify({ t: "hello", v: 2, resume: { connId: m.connId, token: "x".repeat(32), ack: 0 } }));
	await until(() => frames.some(f => f.t === "welcome"), "welcome");
	assert.equal(frames.find(f => f.t === "welcome").resumed, false);
	toMember(host, m, "still-mine");
	await until(() => m.last("still-mine"), "原主不受影响");
	raw.terminate();
});

test("一次广播发给多人：内容、顺序与逐人发送一致，只到本房间的人", async () => {
	const port = await gateway();
	const n = await flakyNet(port);
	const host = await player(port, "HOST"), a = await player(n.port, "A"), old = await legacy(port, "OLD"), stranger = await player(port, "S");
	await room(host, [a, old]);
	assert.equal(host.ws.canCast, true);
	const outsider = stranger.last("roomlist")[4];
	const text = JSON.stringify(["x", '引号"、换行\n、反斜杠\\', { 中文: ["嵌套"] }]);
	toMember(host, a, "before");
	host.ws.cast([a.connId, old.connId, a.connId, outsider, "没有这个人"], text);
	toMember(host, a, "after");
	await until(() => a.last("after") && old.last("x"), "送达");
	assert.deepEqual(a.log.slice(-3), [["before"], JSON.parse(text), ["after"]], "重复编号只发一次，顺序不变");
	assert.deepEqual(old.last("x"), JSON.parse(text), "旧客户端也收得到");
	assert.equal(stranger.last("x"), undefined, "不能发给别的房间");
	a.ws.cast([host.last("onconnection")[1]], text);
	await sleep(50);
	assert.equal(old.got("x").length, 1, "非房主不能广播");
	// 断线期间的广播同样会补发
	n.cut();
	for (let i = 0; i < 5; i++) host.ws.cast([a.connId, old.connId], JSON.stringify(["n", i]));
	n.restore();
	await until(() => a.got("n").length === 5, "补发", 8000);
	assert.deepEqual(a.got("n").map(m => m[1]), [0, 1, 2, 3, 4]);
});

test("旧网关不支持 cast：客户端据此退回逐人发送", async () => {
	const server = new WebSocketServer({ port: 0 });
	await new Promise(r => server.once("listening", r));
	server.on("connection", c => {
		c.send('{"t":"hi","v":2}');
		c.on("message", d => JSON.parse(d).t === "hello" && (c.send(JSON.stringify({ t: "welcome", connId: "1", token: "t", resumed: false, ack: 0, heartbeatMs: 5000, peers: [] })), c.send('{"t":"msg","seq":1,"ack":0,"p":"[\\"roomlist\\",[],[],[],\\"1\\"]"}')));
	});
	const p = await player(server.address().port, "KEY");
	assert.equal(p.ws.canCast, false);
	p.ws.close();
	server.close();
});

test("压缩：重复内容的上传量明显变小，且按解压后的大小限制", async () => {
	const { WebSocket } = await import("ws");
	const port = await gateway({ maxPayloadBytes: 200_000 });
	const c = new WebSocket(`ws://127.0.0.1:${port}/lobby?nv=2`);
	await until(() => c.readyState === 1, "连接");
	assert.match(c.extensions, /permessage-deflate/);
	let closed = false;
	c.on("close", () => (closed = true));
	c.on("error", () => {});
	c.send(JSON.stringify({ t: "hello", v: 2, x: "a".repeat(300_000) }));
	await until(() => closed, "解压后超限的消息被拒");
});

test("新旧客户端可以同房间；旧客户端断开立即算离线", async () => {
	const port = await gateway();
	const host = await player(port, "HOST"), old = await legacy(port, "OLD");
	await room(host, [old]);
	toMember(host, old, "hello");
	await until(() => old.last("hello"), "转发");
	old.say("result", 7);
	await until(() => host.last("onmessage"), "回应");
	assert.equal(host.last("onmessage")[2], '["result",7]');
	old.ws.terminate();
	await until(() => host.last("onclose"), "离线", 500);
});

test("新客户端连到旧服务器：退化为直接转发", async () => {
	const server = new WebSocketServer({ port: 0 });
	await new Promise(r => server.once("listening", r));
	const got = [];
	let conn;
	server.on("connection", c => { conn = c; c.send('["roomlist",[],[],[],"1"]'); c.on("message", d => got.push(d.toString())); });
	const p = await player(server.address().port, "KEY");
	p.ws.send("heartbeat");
	await until(() => got.includes("heartbeat"), "原样发送");
	assert.equal(p.ws.holdFor("1", 0, 1000), 0);
	conn.close();
	await until(() => p.closed, "照常关闭");
	server.close();
});

test("一开始就连不上：报错一次，不重试", async () => {
	const p = { };
	const ws = createOnlineSocket("ws://127.0.0.1:1/", { isAuto: () => false, toggleAuto() {} });
	ws.onerror = () => (p.error = (p.error ?? 0) + 1);
	ws.onclose = () => (p.closed = (p.closed ?? 0) + 1);
	await until(() => p.closed, "关闭");
	await sleep(50);
	assert.deepEqual(p, { error: 1, closed: 1 });
});

test("断线期间自动进入的托管，恢复后取消，且早于补发消息；手动托管保持不变", async () => {
	const port = await gateway();
	const n = await flakyNet(port);
	const host = await player(port, "HOST"), m = await player(n.port, "MEMBER");
	await room(host, [m]);
	n.cut();
	await until(() => !m.ws.linked, "断线");
	m.auto = true;
	toMember(host, m, "question");
	let autoAtQuestion;
	const base = m.ws.onmessage;
	m.ws.onmessage = e => { if (e.data.includes("question")) autoAtQuestion = m.auto; base(e); };
	n.restore();
	await until(() => m.last("question"), "补发", 8000);
	assert.equal(autoAtQuestion, false);
	m.auto = true;
	n.cut();
	await until(() => !m.ws.linked, "再次断线");
	n.restore();
	await until(() => m.ws.linked, "再次恢复", 8000);
	assert.equal(m.toggles, 1);
});

test("消息过大或过密会被断开，不影响其他人", async () => {
	const port = await gateway({ maxPayloadBytes: 10000, messageBurst: 50, messagesPerSecond: 1 });
	const other = await player(port, "OTHER"), flood = await player(port, "FLOOD");
	for (let i = 0; i < 80; i++) flood.say("server", "nothing");
	await until(() => flood.closed, "过密");
	assert.equal(flood.closed.reason, "rate-limited");
	const big = await legacy(port, "BIG");
	big.say("server", "status", "x".repeat(20000));
	await until(() => big.closed, "过大");
	other.say("server", "status", "ok");
	await until(() => other.last("updateclients")?.[1].some(c => c[3] === "ok"), "其他人正常");
});

test("网关重启：客户端自动重连后得到明确结果", async () => {
	const g1 = createGateway({ port: 0, heartbeatMs: 50 });
	const port = await g1.start();
	const p = await player(port, "KEY");
	await g1.stop();
	const g2 = createGateway({ port, heartbeatMs: 50 });
	await g2.start();
	cleanups.push(() => g2.stop());
	await until(() => p.closed, "会话失效", 8000);
	assert.equal(p.closed.reason, "resume-failed");
});

// ── 一局结束后保留房间 ──
const enter = (p, id) => p.say("server", "enter", id, p.key, "liubei");
/** 开一局并打完，返回房间号。之后各人“重载页面”：旧连接离开，再用同一凭据新开一个 */
async function finished(port, keys, { leaving = false, options } = {}) {
	const players = [];
	for (const key of keys) players.push(await player(port, key));
	const [host, ...members] = players;
	const id = await room(host, members, { mode: "identity", player_number: "5", ...options });
	host.say("server", "config", { mode: "identity", player_number: "5", gameStarted: true, ...options });
	await until(() => members.every(m => !m.closed), "都在");
	host.say("server", "rest", leaving);
	await sleep(30);
	return { id, players };
}
const back = async (port, old) => {
	old.ws.close();
	return player(port, old.key);
};

test("打完保留房间：成员先回来就等着，房主回来开好房间后自动接进去，房间号不变", async () => {
	const port = await gateway();
	const { id, players } = await finished(port, ["H", "A", "B"]);
	players[0].ws.close();
	const a = await back(port, players[1]);
	await sleep(50);
	enter(a, id);
	await until(() => a.last("waitroom"), "A 等房主");
	assert.equal(a.last("waitroom")[1], "房主");
	const host = await player(port, "H");
	enter(host, id);
	await until(() => host.last("createroom"), "房主拿回房间");
	assert.deepEqual(host.last("createroom"), ["createroom", id], "房主用自己的设置，不用下发");
	const b = await back(port, players[2]);
	enter(b, id); // 房主还没准备好时到达，也要排队而不是失败
	await until(() => b.last("waitroom"), "B 排队");
	host.say("server", "config", { mode: "identity" });
	await until(() => host.got("onconnection").length === 2, "两人都接进来了");
	assert.equal(a.last("enterroomfailed"), undefined);
	assert.equal(b.last("enterroomfailed"), undefined);
});

test("成员比房主先回来：不会被接回打完的那局，房主离开后马上接手", async () => {
	const port = await gateway();
	const { id, players } = await finished(port, ["H", "A"]);
	const joined = players[0].got("onconnection").length;
	const a = await back(port, players[1]);
	enter(a, id); // 房主的页面还停在结算画面
	await until(() => a.last("waitroom"), "A 先等着");
	assert.equal(players[0].got("onconnection").length, joined, "没有接回上一局");
	players[0].say("server", "rest", true);
	players[0].ws.close();
	await until(() => a.last("createroom"), "A 接手");
	assert.equal(a.last("createroom")[1], id);
});

test("房主没有回来：换等着的成员当房主，沿用房间设置；原房主晚到就作为成员进去", async () => {
	const port = await gateway({ takeOverMs: 250 });
	const { id, players } = await finished(port, ["H", "A", "B"]);
	players[0].ws.close();
	const a = await back(port, players[1]), b = await back(port, players[2]);
	await sleep(30);
	enter(a, id);
	enter(b, id);
	await until(() => a.last("waitroom") && b.last("waitroom"), "都在等");
	assert.equal(a.last("createroom"), undefined, "时间没到不换人");
	await until(() => a.last("createroom"), "A 接手");
	assert.equal(a.last("createroom")[1], id);
	assert.equal(a.last("createroom")[2].player_number, "5");
	assert.equal(b.last("createroom"), undefined);
	a.say("server", "config", { mode: "identity" });
	await until(() => a.got("onconnection").length === 1, "B 跟过来");
	const host = await player(port, "H");
	enter(host, id);
	await until(() => a.got("onconnection").length === 2, "原房主作为成员进来");
	assert.equal(host.last("createroom"), undefined);
	// 原房主自己另开一间：不能把别人正用着的房间顶掉
	const h2 = await back(port, host);
	h2.say("server", "create", "H", "房主", "caocao");
	await until(() => h2.last("createroom"), "另开一间");
	assert.notEqual(h2.last("createroom")[1], id);
	await sleep(50);
	assert.equal(a.closed, null, "A 的房间不受影响");
});

test("房主点了离开：第一个回来的成员马上当房主", async () => {
	const port = await gateway();
	const { id, players } = await finished(port, ["H", "A"], { leaving: true });
	players[0].ws.close();
	const a = await back(port, players[1]);
	await sleep(30);
	enter(a, id);
	await until(() => a.last("createroom"), "A 当房主");
	assert.equal(a.last("createroom")[1], id);
});

test("保留的房间：外人进不来，不等了就让出位置，没人回来会过期；没打完就散的房间不保留", async () => {
	const port = await gateway({ takeOverMs: 150, restMs: 200 });
	const { id, players } = await finished(port, ["H", "A", "B"]);
	players[0].ws.close();
	const stranger = await player(port, "X");
	await sleep(30);
	enter(stranger, id);
	await until(() => stranger.last("enterroomfailed"), "外人被拒绝");
	const a = await back(port, players[1]), b = await back(port, players[2]);
	enter(a, id);
	await until(() => a.last("waitroom"), "A 在等");
	a.say("server", "stopwaiting");
	await sleep(250);
	assert.equal(a.last("createroom"), undefined, "不等了就不会被安排当房主");
	await sleep(150);
	enter(b, id);
	await until(() => b.last("enterroomfailed"), "已经过期");

	const host = await player(port, "H2"), m = await player(port, "M2"), open = await room(host, [m]);
	host.say("server", "rest", false); // 还没开局，不算
	host.ws.close();
	await until(() => m.last("selfclose"), "房间解散");
	const again = await back(port, m);
	enter(again, open);
	await until(() => again.last("enterroomfailed"), "没有保留");
});

test("启用账号：没登录连不上；拿到别人的凭据也冒充不了；换了账号不能接上原来的会话", async () => {
	const keys = { "u=1": "key-one", "u=2": "key-two" };
	const port = await gateway({ identify: async cookie => keys[cookie] ?? null });
	const connect = (cookie, first) =>
		new Promise(resolve => {
			const ws = new NodeWS(`ws://127.0.0.1:${port}/lobby?${VERSION_PARAM}=2`, { headers: cookie ? { cookie } : {} }), got = [];
			ws.on("error", () => {});
			ws.on("message", data => {
				const frame = JSON.parse(data);
				got.push(frame);
				if (frame.t === "hi") ws.send(JSON.stringify({ t: "hello", v: 2, ...first }));
				if (frame.t === "welcome") resolve({ ws, got, welcome: frame });
			});
			ws.on("unexpected-response", (_req, res) => resolve({ status: res.statusCode }));
		});
	assert.equal((await connect()).status, 401);
	assert.equal((await connect("u=3")).status, 401);
	const say = (c, key) => c.ws.send(JSON.stringify({ t: "msg", seq: 1, ack: 0, p: JSON.stringify(["server", "key", [key, "1"]]) }));
	const one = await connect("u=1"), thief = await connect("u=2");
	say(one, "key-one");
	say(thief, "key-one");
	await until(() => thief.got.some(f => f.t === "end"), "冒充者被断开");
	await until(() => one.got.some(f => f.p?.includes("updateevents")), "本人正常");
	const stolen = await connect("u=2", { resume: { connId: one.welcome.connId, token: one.welcome.token, ack: 0 } });
	assert.equal(stolen.welcome.resumed, false);
	for (const c of [one, thief, stolen]) c.ws.terminate();
});
