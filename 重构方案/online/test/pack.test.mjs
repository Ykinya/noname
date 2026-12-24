import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";
import { checkPack, writePack } from "../pack.mjs";

test("启动包：内容和实际发送的一致；只差类型转换的空白仍可用；文件变了就不用", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-")), target = path.join(dir, "pack"), warnings = [];
	fs.mkdirSync(path.join(dir, "www"));
	fs.writeFileSync(path.join(dir, "www/a.js"), "export const 名 = 1;\n");
	fs.writeFileSync(path.join(dir, "www/b.skel"), Buffer.from([0, 255, 1]));
	const overlay = blank => url => (url === "/online/protocol.js" ? "export {};" + blank : null);
	const check = o => checkPack(target, path.join(dir, "www"), o, text => warnings.push(text));
	const { files } = await writePack(target, ["/a.js", "/b.skel", "/online/protocol.js", "/没有.js"], path.join(dir, "www"), overlay(""));
	assert.equal(files, 3);
	const [head, ...lines] = zlib.brotliDecompressSync(fs.readFileSync(target + ".br")).toString().trimEnd().split("\n").map(line => JSON.parse(line));
	assert.equal(head.files, 3);
	assert.equal(lines[0].b, "export const 名 = 1;\n");
	assert.deepEqual([...Buffer.from(lines[1].b, "base64")], [0, 255, 1]);
	assert.equal(check(overlay("")), target + ".br");
	assert.equal(check(overlay("   ")), target + ".br", "换了 Node 版本，只多了空白");
	assert.equal(warnings.length, 0);
	fs.appendFileSync(path.join(dir, "www/a.js"), "// 改了");
	assert.equal(check(overlay("")), null);
	assert.match(warnings[0], /不一致/);
	fs.rmSync(dir, { recursive: true, force: true });
});
