// 补丁的行为测试。设置 GAME_DIR 后，还会对真实游戏文件验证一遍。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { applyPatch, browserModule, createEngineOverlay, extensionPatches, optionalPatches, patches } from "../engine-patches.mjs";

const names = Object.keys(patches);
function fakeGame(mutate = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "noname-patch-"));
	for (const name of names) {
		const file = path.join(root, name);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, mutate[name] ?? patches[name].map(([from]) => from).join("\n// …\n"));
	}
	return root;
}

test("位置都对得上：全部打补丁", () => {
	const root = fakeGame();
	const overlay = createEngineOverlay(root);
	assert.equal(overlay.status(), true);
	for (const name of names) for (const [, to] of patches[name]) assert.ok(overlay("/" + name).includes(to));
	assert.equal(overlay("/noname/ui/index.js"), null);
	assert.equal(overlay("/toString"), null);
	fs.rmSync(root, { recursive: true });
});

test("任何一处对不上：全部退回原文件；更新文件后自动重试", () => {
	const root = fakeGame({ "mode/connect.js": "已经改版" });
	const warnings = [];
	const overlay = createEngineOverlay(root, m => warnings.push(m));
	assert.equal(overlay.status(), false);
	assert.ok(overlay("/noname/game/index.js").includes("new WebSocket(url)"));
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /mode\/connect\.js/);
	const fixed = path.join(root, "mode/connect.js");
	fs.writeFileSync(fixed, patches["mode/connect.js"].map(([from]) => from).join("\n"));
	fs.utimesSync(fixed, new Date(), new Date(Date.now() + 5000));
	assert.equal(overlay.status(), true);
	fs.rmSync(root, { recursive: true });
});

test("十周年 UI 的修复各自独立：缺文件不报错，对不上只影响自己", () => {
	const root = fakeGame();
	const [first, second] = Object.keys(extensionPatches);
	const write = (name, text) => (fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }), fs.writeFileSync(path.join(root, name), text));
	const warnings = [];
	const overlay = createEngineOverlay(root, m => warnings.push(m));
	assert.equal(overlay("/" + first), null);
	assert.deepEqual(warnings, []);
	write(first, "作者已改版");
	write(second, extensionPatches[second][0][0]);
	assert.equal(overlay("/" + first), "作者已改版");
	assert.ok(overlay("/" + second).includes(extensionPatches[second][0][1]));
	assert.equal(overlay.status(), true, "不影响断线恢复");
	assert.equal(warnings.length, 1);
	fs.rmSync(root, { recursive: true });
});

test("E2：只有网络中断才延长等待", async () => {
	const [from, to] = patches["noname/library/element/player.js"][0];
	const run = hold => {
		const calls = [];
		const lib = { node: { torespondtimeout: {} } };
		const timers = [];
		const player = { unwait: r => calls.push(r), ws: { ws: { wsid: "9", close: () => calls.push("close") } } };
		const game = hold && { ws: { holdFor: (id, asked, limit) => (calls.push([id, limit]), hold.shift()) } };
		new Function("lib", "game", "player", "time", "setTimeout", to).call({ playerid: "9" }, lib, game || {}, player, 30000, (fn, ms) => (timers.push(ms), timers.length < 9 && queueMicrotask(fn), 1));
		return new Promise(r => setTimeout(() => r({ calls, timers }), 5));
	};
	assert.notEqual(from, to);
	assert.deepEqual(await run(null), { calls: ["ai", "close"], timers: [35000] }, "局域网直连时没有 game.ws，行为与原来一致");
	const held = await run([1000, 35000, 0]);
	assert.deepEqual(held.timers, [35000, 1000, 35000]);
	assert.deepEqual(held.calls.slice(-2), ["ai", "close"]);
});

test("E5：能用 cast 时只发一次；不能用、只有一人、或局域网直连时逐人发送", () => {
	const [, to] = patches["noname/game/index.js"].find(([from]) => from.includes("lib.node.clients"));
	class NodeWS { constructor(id) { this.wsid = id; } }
	const run = (canCast, clients) => {
		const out = [];
		const make = c => ({ inited: true, ws: new NodeWS(c.id), ...c, send: (...a) => out.push(["send", c.id, ...a]) });
		const lib = { node: { clients: clients.map(make) }, element: { NodeWS } };
		const game = { ws: { canCast, cast: (ids, m) => out.push(["cast", ids, JSON.parse(m)]) } };
		const get = { stringifiedResult: x => (typeof x === "function" ? "F" : x) };
		new Function("lib", "game", "get", "func", "args", to + "}}")(lib, game, get, () => {}, [1, "二"]);
		return out;
	};
	const two = [{ id: "1" }, { id: "2" }, { id: "3", inited: false }, { id: "4", closed: true }];
	assert.deepEqual(run(true, two), [["cast", ["1", "2"], ["exec", "F", 1, "二"]]]);
	assert.deepEqual(run(false, two.slice(0, 3)).map(x => x[1]), ["1", "2"]);
	assert.deepEqual(run(true, [{ id: "1" }]).map(x => x[0]), ["send"]);
	assert.deepEqual(run(true, [{ id: "1" }, { id: "2", ws: {} }]).map(x => x[0]), ["send", "send"]);
});

test("发给浏览器的模块不含类型，也不引用 .ts", () => {
	for (const file of ["client.ts", "protocol.ts", "extensions.ts"]) {
		const code = browserModule(file);
		assert.doesNotMatch(code, /\.ts"|^interface |^import type/m);
	}
});

test("两份入口配置都转发了全部补丁文件", () => {
	const deploy = path.join(import.meta.dirname, "../../deploy");
	const caddy = fs.readFileSync(path.join(deploy, "Caddyfile"), "utf8").match(/@patched path (.+)/)[1].split(" ").sort();
	const nginx = new RegExp(fs.readFileSync(path.join(deploy, "nginx.conf"), "utf8").match(/location ~ "(\^\/\(online.+)" \{/)[1]);
	const files = [...names, ...Object.keys(optionalPatches), ...Object.keys(extensionPatches)].map(name => "/" + name);
	assert.deepEqual(caddy, [...files, "/online/*"].sort());
	for (const file of [...files, "/online/client.js", "/online/protocol.js"]) assert.match(file, nginx);
	assert.doesNotMatch("/noname/ui/index.js", nginx);
});

test("真实游戏文件", { skip: !process.env.GAME_DIR && "未设置 GAME_DIR" }, () => {
	// 重构后的十周年 UI 自带修复，不需要打补丁
	const refactored = fs.existsSync(path.join(process.env.GAME_DIR, "extension/十周年UI/src/bridge/index.js"));
	for (const name of [...names, ...Object.keys(optionalPatches), ...(refactored ? [] : Object.keys(extensionPatches))]) applyPatch(name, fs.readFileSync(path.join(process.env.GAME_DIR, name), "utf8"));
});
