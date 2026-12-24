import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createAccounts } from "../accounts.ts";
import { createAccountsHttp } from "../accounts-http.ts";
import { addChoiceSettings, applyHouseRules, choices, lordChoices, luckyDraw } from "../house.ts";
import { STAND_INS, standIn } from "../portraits.ts";

const feedbackDir = fs.mkdtempSync(path.join(os.tmpdir(), "noname-feedback-")), accounts = createAccounts(":memory:");
let server, base, admin, player, other;
before(async () => {
	for (const [name, role] of [["admin", "admin"], ["zhaoyun", "player"], ["machao", "player"]]) await accounts.createUser(name, "a-password", role);
	const handle = createAccountsHttp(accounts, { lobbyPath: "/lobby", feedbackDir });
	server = http.createServer((req, res) => handle(req, res, new URL(req.url, "http://x")));
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	base = "http://127.0.0.1:" + server.address().port;
	[admin, player, other] = await Promise.all(["admin", "zhaoyun", "machao"].map(async name => "noname_session=" + (await accounts.login(name, "a-password")).token));
});
after(() => (server.close(), server.closeAllConnections(), accounts.close(), fs.rmSync(feedbackDir, { recursive: true, force: true })));

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(5000, 7)]);
const post = async (url, cookie, body, headers = {}) => {
	const response = await fetch(base + url, { method: "POST", headers: { cookie, "X-Noname": "1", ...headers }, body: JSON.stringify(body) });
	return { status: response.status, data: await response.json() };
};
const put = (url, cookie, body, headers = { "X-Noname": "1" }) => fetch(base + url, { method: "PUT", headers: { cookie, ...headers }, body }).then(r => r.status);

test("反馈：文字和图片存得下来，只有管理员看得到", async () => {
	assert.equal((await post("/account/feedback", "", { text: "没登录" })).status, 401);
	const { data } = await post("/account/feedback", player, { text: " 发动遗计没反应 ", context: { 界面: "联机对局", 空的: "", 浏览器: "x".repeat(9000) } });
	assert.equal(await put(`/account/feedback/image?id=${data.id}&n=0`, player, PNG), 200);
	const [saved] = accounts.feedback();
	assert.deepEqual([saved.name, saved.text, saved.images], ["zhaoyun", "发动遗计没反应", [{ n: 0, type: "image/png", size: PNG.length }]]);
	assert.deepEqual(Object.keys(saved.context), ["界面", "浏览器"]);
	assert.ok(saved.context.浏览器.length <= 2200);

	const image = `/account/admin/feedback/image?id=${data.id}&n=0`;
	for (const cookie of ["", player, admin]) assert.notEqual((await fetch(base + image, { headers: { cookie } })).status, 200, "没有后台凭据");
	const { token } = (await post("/account/admin/enter", admin, { password: "a-password" })).data, headers = { "X-Admin-Token": token };
	const got = await fetch(base + image, { headers: { cookie: admin, ...headers } });
	assert.equal(got.headers.get("content-type"), "image/png");
	assert.ok(Buffer.from(await got.arrayBuffer()).equals(PNG));
	assert.equal((await post("/account/admin/feedback", player, { id: data.id, remove: true })).status, 403);
	assert.equal((await post("/account/admin/feedback", admin, { id: data.id, done: true }, headers)).data.feedback[0].done, true);
	assert.deepEqual((await post("/account/admin/feedback", admin, { id: data.id, remove: true }, headers)).data.feedback, []);
	assert.ok(!fs.existsSync(path.join(feedbackDir, String(data.id))), "图片一起删掉");
});

test("反馈：不是图片、太大、太多、别人的，都不收，也不留半截文件", async () => {
	const { data } = await post("/account/feedback", player, { text: "x" }), url = n => `/account/feedback/image?id=${data.id}&n=${n}`;
	assert.equal(await put(url(0), player, "<script>alert(1)</script>"), 415);
	assert.equal(await put(url(0), player, "<svg xmlns='http://www.w3.org/2000/svg'/>"), 415);
	assert.equal(await put(url(9), player, PNG), 400);
	assert.equal(await put(url("../../x"), player, PNG), 400);
	assert.equal(await put(url(0), other, PNG), 404);
	assert.equal(await put(url(0), player, PNG, {}), 403);
	assert.equal(await put(url(1), player, Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)])).catch(() => 413), 413);
	assert.deepEqual(fs.readdirSync(path.join(feedbackDir, String(data.id))), []);
	// 同时来一大批坏图，也一个都不留
	for (let round = 0; round < 15; round++) assert.deepEqual([...new Set(await Promise.all(Array.from({ length: 20 }, (_, i) => put(url(i % 9), player, "不是图片"))))], [415]);
	assert.deepEqual(fs.readdirSync(path.join(feedbackDir, String(data.id))), []);
	assert.equal((await post("/account/feedback", player, { text: "字".repeat(10_001) })).status, 413);
	let last;
	for (let i = 0; i < 31; i++) last = (await post("/account/feedback", other, { text: "x" })).status;
	assert.equal(last, 429);
});

test("联机规则：没调过时候选 30、主公 35；调过的照用，最多 50；关掉引擎的一次换牌；点将单挑改成普通单挑", () => {
	const lib = { config: { mode_config: { identity: { connect_choice_count: 12 } } }, configOL: { mode: "single", change_card: true, single_mode: "dianjiang" } };
	applyHouseRules(lib);
	assert.deepEqual(lib.configOL, { mode: "single", choice_count: 30, choice_lord: 35, change_card: false, single_mode: "normal" });
	lib.configOL = { mode: "identity", choice_lord: 99 };
	applyHouseRules(lib);
	assert.deepEqual(lib.configOL, { mode: "identity", choice_count: 12, choice_lord: 50 });
});

test("选将数量：联机读房间配置，单机读模式设置；名单不够时平分；主公的先放主公技武将", () => {
	const lib = { config: { mode: "identity", mode_config: { identity: { choice_count: "50" } } }, configOL: { choice_count: 20, choice_lord: 40 } }, game = { players: Array(8) };
	const single = { lib, game, _status: {} }, online = { lib, game, _status: { connectMode: true } };
	assert.deepEqual([choices(single), choices(single, true), choices(online), choices(online, true)], [50, 35, 20, 40]);
	assert.deepEqual([choices(online, false, Array(80)), choices(online, false, Array(3)), choices(online, false, Array(800))], [10, 1, 20]);
	lib.config.mode_config.identity.choice_count = 1;
	assert.equal(choices(single), 5);
	const make = names => {
		const list = [...names];
		list.randomGets = n => make(list.slice(0, Math.max(0, n)));
		list.filter = f => make(Array.prototype.filter.call([...list], f));
		return list;
	};
	const pick = (lords, others, total) => [...lordChoices(make(lords), make(others), total, () => 0)];
	assert.deepEqual(pick(["刘备", "曹操"], ["刘备", "关羽", "张飞"], 4), ["刘备", "曹操", "关羽", "张飞"]);
	assert.deepEqual(pick(["刘备", "曹操", "孙权"], ["关羽"], 2), ["刘备", "曹操"]);
	assert.deepEqual(pick([], ["关羽", "张飞"], 1), ["关羽"]);
});

test("设置里每个模式都有“选将数量”；有主公的多一项；点将单挑不再列出", () => {
	const lib = { mode: { identity: { config: {}, connect: {} }, single: { config: {}, connect: { connect_single_mode: { item: { normal: "新1v1", dianjiang: "点将单挑" } } } }, stone: { config: {} } } };
	addChoiceSettings(lib);
	addChoiceSettings(lib);
	assert.deepEqual(Object.keys(lib.mode.identity.connect), ["connect_choice_count", "connect_choice_lord"]);
	assert.deepEqual(Object.keys(lib.mode.single.config), ["choice_count"]);
	assert.deepEqual(Object.keys(lib.mode.single.connect.connect_single_mode.item), ["normal"]);
	assert.deepEqual(lib.mode.stone.config, {});
});

test("手气卡：每位真人最多 7 次，可以中途停；电脑不问；换下来的牌不会多出或丢失", async () => {
	const pile = Array.from({ length: 60 }, (_, id) => ({ id, removeGaintag() {}, discard() { pile.push(this); } }));
	const asked = {};
	const make = (name, times, online) => {
		const p = { playerid: name, cards: pile.splice(0, 4), getCards: () => [...p.cards], countCards: () => p.cards.length, isOnline: () => online, directgain: cards => (p.cards = cards), wait: f => (p.answer = f) };
		const reply = () => setTimeout(() => p.answer({ bool: (asked[name] = (asked[name] ?? 0) + 1) <= times }), 1);
		p.send = reply;
		p.chooseBool = () => ({ forResult: async () => ({ bool: (asked[name] = (asked[name] ?? 0) + 1) <= times }) });
		p.unwait = result => p.answer(result);
		return p;
	};
	const me = make("房主", 99, false), guest = make("成员", 2, true), ai = make("电脑", 99, false);
	const game = { me, players: [me, guest, ai], broadcastAll: (f, player, cards) => cards.forEach(c => (c.removeGaintag(), player.cards.splice(player.cards.indexOf(c), 1), c.discard(false))), updateRoundNumber() {} };
	await luckyDraw({}, { game, get: { cards: n => pile.splice(0, n) } });
	assert.deepEqual(asked, { 房主: 7, 成员: 3 });
	assert.deepEqual([me, guest, ai].map(p => p.cards.length), [4, 4, 4]);
	assert.equal(new Set([...pile, ...me.cards, ...guest.cards, ...ai.cards].map(c => c.id)).size, 60);
	assert.equal(pile.length, 48);
});

test("没有配图的武将用同一个人的图；其他图不动", () => {
	assert.equal(standIn("image/character/pot_xiahouba.jpg"), "image/character/xiahouba.jpg");
	assert.deepEqual(standIn(["image/character/pot_xiahouba.jpg", "image/character/default_silhouette_male.jpg"]), ["image/character/xiahouba.jpg", "image/character/default_silhouette_male.jpg"]);
	for (const same of ["image/character/caocao.jpg", "image/character/constructor.jpg", "extension/x/pot_xiahouba.jpg"]) assert.equal(standIn(same), same);
	for (const other of Object.values(STAND_INS)) assert.ok(!Object.hasOwn(STAND_INS, other), "替代的图自己不能也缺：" + other);
});
