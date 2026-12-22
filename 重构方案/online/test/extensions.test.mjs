// 扩展加载检查、规则清单与差异说明
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createContentHash } from "../content-hash.mjs";
import { affectsRules, buildRules, checkExtension, compareVersions, describeDifferences, inferLevel, sha256 } from "../extensions.ts";

test("SHA-256 与标准实现一致（含中文、边界长度）", () => {
	for (const text of ["", "abc", "无名杀", ..."55 56 57 63 64 65 119 120 1000".split(" ").map(n => "x".repeat(Number(n)))]) assert.equal(sha256(text), createHash("sha256").update(text).digest("hex"), `长度 ${text.length}`);
});

test("版本比较", () => {
	const sorted = ["1.9", "1.10", "1.11.6", "1.11.6.1", "1.11.6.2", "v1.12.0", "2"];
	for (let i = 0; i < sorted.length; i++) for (let j = 0; j < sorted.length; j++) assert.equal(compareVersions(sorted[i], sorted[j]), Math.sign(i - j), `${sorted[i]} 与 ${sorted[j]}`);
	assert.equal(compareVersions("1.11", "1.11.0"), 0);
});

test("加载检查：低于最低版本就跳过，高于已测版本只提醒，没声明不管", () => {
	assert.match(checkExtension("甲", { minNonameVersion: "1.12" }, "1.11.6.2").block, /《甲》需要无名杀 1\.12 或更高版本，当前是 1\.11\.6\.2/);
	assert.deepEqual(checkExtension("甲", { minNonameVersion: "1.11.6.1" }, "1.11.6.2"), {});
	assert.match(checkExtension("甲", { maxTestedVersion: "1.11.5" }, "1.11.6.2").warn, /1\.11\.5 及以下测试过/);
	assert.deepEqual(checkExtension("甲", {}, "1.11.6.2"), {});
});

test("级别推断：声明优先；带武将、卡牌或技能的算规则内容，界面和皮肤不算", () => {
	const level = (info, pack) => affectsRules(info, inferLevel(info, pack));
	assert.equal(level({}, { character: { character: { a: [] } } }), true);
	assert.equal(level({}, { skill: { skill: { a: {} } } }), true);
	assert.equal(level({}, { character: { character: {} }, card: {} }), false);
	assert.equal(level({ level: "ui" }, { skill: { skill: { a: {} } } }), false);
	assert.equal(level({ level: "asset" }), false);
	assert.equal(level({ level: "engine" }), true);
	assert.equal(level({ level: "ui", affectsRules: true }), true);
});

test("规则清单：与启用顺序无关；差异逐条说明", () => {
	const a = { name: "甲", version: "1.0", hash: "h1" }, b = { name: "乙", version: "2.0", hash: "h2" };
	const mine = buildRules("1.11.6", "e1", [a, b]);
	assert.equal(mine.hash, buildRules("1.11.6", "e1", [b, a]).hash);
	assert.match(mine.hash, /^[0-9a-f]{64}$/);
	assert.deepEqual(describeDifferences(buildRules("1.11.6", "e1", [b, a]), mine), []);
	const diff = (version, engine, items) => describeDifferences(buildRules(version, engine, items), mine);
	assert.deepEqual(diff("1.11.7", "e2", [a, b]), ["游戏版本不同：房主 1.11.7，你 1.11.6"]);
	assert.match(diff("1.11.6", "e2", [a, b])[0], /不是同一份.*刷新/);
	assert.deepEqual(diff("1.11.6", "e1", [{ ...a, version: "1.1" }, { name: "丙", version: "3", hash: "" }]), ["你没有启用扩展《丙》（房主 3）", "扩展《甲》版本不同：房主 1.1，你 1.0", "你多启用了扩展《乙》（2.0），房主没有"]);
	assert.deepEqual(diff("1.11.6", "e1", [{ ...a, hash: "别的" }, b]), ["扩展《甲》版本号相同，但内容不同"]);
	assert.deepEqual(describeDifferences(undefined, mine), [], "旧版房主没有公布，放行");
	assert.deepEqual(describeDifferences(mine, null), [], "取不到本机数据，放行");
});

test("内容哈希：只认代码；换行符、图片、样式不影响；改动能发现", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "noname-hash-"));
	const write = (name, text) => (fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }), fs.writeFileSync(path.join(root, name), text));
	write("noname/a.js", "1\n2\n");
	write("extension/甲/extension.js", "x\n");
	write("extension/甲/info.json", '{"version":"1.0","minNonameVersion":"1.11"}');
	write("extension/乙/extension.js", "y\n");
	write("extension/乙/info.json", "{写错了");
	const read = createContentHash(root, { checkMs: 0 });
	const first = await read();
	assert.equal(first.extensions["甲"].info.minNonameVersion, "1.11");
	assert.equal(first.extensions["乙"].info.version, undefined, "info.json 写错时按未声明处理");
	write("noname/a.js", "1\r\n2\r\n");
	write("extension/甲/a.png", "图");
	write("extension/甲/a.css", "b{}");
	await read();
	await read.settled();
	assert.deepEqual(await read(), first);
	write("extension/甲/extension.js", "改了");
	assert.deepEqual(await read(), first, "先返回上次的结果，同时在后台更新");
	await read.settled();
	const second = await read();
	assert.notEqual(second.extensions["甲"].hash, first.extensions["甲"].hash);
	assert.equal(second.extensions["乙"].hash, first.extensions["乙"].hash);
	assert.equal(second.engine, first.engine);
	fs.rmSync(root, { recursive: true });
});
