// 安装向导的测试：本机假服务器和小压缩包，不连外网。运行：node --test tests/deploy/setup.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";

const deploy = path.join(import.meta.dirname, "../../deploy"), script = path.join(deploy, "docker/setup.mjs");
process.env.SETUP_IMPORT = "1";
const { contentsOf } = await import("../../deploy/docker/setup.mjs");
delete process.env.SETUP_IMPORT;

/** 做一个最简单的 zip */
function zip(files) {
	const parts = [], directory = [];
	let offset = 0;
	for (const [name, content] of Object.entries(files)) {
		const data = Buffer.from(content), packed = zlib.deflateRawSync(data), title = Buffer.from(name), header = Buffer.alloc(30), entry = Buffer.alloc(46), crc = zlib.crc32(data);
		header.writeUInt32LE(0x04034b50, 0), header.writeUInt16LE(0x800, 6), header.writeUInt16LE(8, 8), header.writeUInt32LE(crc, 14), header.writeUInt32LE(packed.length, 18), header.writeUInt32LE(data.length, 22), header.writeUInt16LE(title.length, 26);
		entry.writeUInt32LE(0x02014b50, 0), entry.writeUInt16LE(0x800, 8), entry.writeUInt16LE(8, 10), entry.writeUInt32LE(crc, 16), entry.writeUInt32LE(packed.length, 20), entry.writeUInt32LE(data.length, 24), entry.writeUInt16LE(title.length, 28), entry.writeUInt32LE(offset, 42);
		parts.push(header, title, packed), directory.push(entry, title);
		offset += 30 + title.length + packed.length;
	}
	const middle = Buffer.concat(directory), end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0), end.writeUInt16LE(Object.keys(files).length, 8), end.writeUInt16LE(Object.keys(files).length, 10), end.writeUInt32LE(middle.length, 12), end.writeUInt32LE(offset, 16);
	return Buffer.concat([...parts, middle, end]);
}
const NOISE = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7919 + (i >> 5)) % 251)).toString("latin1");
const GAME = { "noname.js": "代码不要", "image/character/曹操.jpg": NOISE, "audio/die/a.mp3": "声音", "font/a.woff2": "字体" };
const UI = { "decadeUI-x/extension.js": "代码不要", "decadeUI-x/ui/a.png": "界面图" };
const fingerprint = files => contentsOf(Object.entries(files).filter(([n]) => /\.(jpg|png|mp3|woff2)$/.test(n)).map(([n, c]) => ({ path: n.split("/").slice(1).join("/"), size: Buffer.byteLength(c), crc: zlib.crc32(Buffer.from(c)) })));

async function setup({ game = GAME, ui = UI, change = {}, interrupt = 0, missing = false, noResume = false } = {}) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-test-")), packs = [zip(game), zip(ui)], ranges = [];
	const server = http.createServer((req, res) => {
		const data = packs[req.url === "/game" ? 0 : 1], from = noResume ? 0 : Number(req.headers.range?.match(/\d+/)?.[0] ?? 0);
		ranges.push(req.url + ":" + from);
		if (missing) return res.writeHead(404).end();
		res.writeHead(from ? 206 : 200, { "Content-Length": data.length - from });
		// 发一半就断开，看它会不会接着下
		if (interrupt-- > 0) return res.write(data.subarray(from, from + Math.ceil((data.length - from) / 2)), () => setTimeout(() => res.destroy(), 30));
		res.end(data.subarray(from));
	});
	await new Promise(r => server.listen(0, "127.0.0.1", r));
	const base = `http://127.0.0.1:${server.address().port}`, digest = createHash("sha256").update(packs[0]).digest("hex");
	const run = (...args) =>
		new Promise(resolve => {
			const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, INSTALL_DIR: dir, TEMPLATE_DIR: deploy, NONAME_IMAGE: "someone/noname:latest", SETUP_TEST: JSON.stringify([{ url: base + "/game", sha256: digest, ...change }, { url: base + "/ui", contents: fingerprint(ui) }]) } });
			let output = "";
			child.stdout.on("data", d => (output += d)), child.stderr.on("data", d => (output += d));
			child.stdin.end();
			child.on("exit", code => resolve({ code, output }));
		});
	return { dir, packs, ranges, run, read: f => fs.readFileSync(path.join(dir, f), "utf8"), has: f => fs.existsSync(path.join(dir, f)), clean: () => (server.close(), server.closeAllConnections(), fs.rmSync(dir, { recursive: true, force: true })) };
}
const using = async (options, body) => {
	const t = await setup(options);
	try {
		await body(t);
	} finally {
		t.clean();
	}
};

test("局域网默认设置：只取素材，不占用 443，再运行一次会跳过下载", () =>
	using({}, async t => {
		const { code, output } = await t.run("--yes");
		assert.equal(code, 0, output);
		assert.equal(fs.readFileSync(path.join(t.dir, "game/image/character/曹操.jpg"), "latin1"), Buffer.from(NOISE).toString("latin1"));
		assert.ok(t.has("game/extension/十周年UI/ui/a.png") && t.has("game/audio/die/a.mp3"));
		assert.ok(!t.has("game/noname.js") && !t.has("game/extension/十周年UI/extension.js"), "代码不该取出来");
		assert.ok(!t.has("noname.full.zip") && !t.has("noname.full.zip.part"), "下载的压缩包应当清理");
		const compose = t.read("docker-compose.yml"), env = t.read(".env");
		assert.doesNotMatch(compose, /build:|dockerfile|HTTPS_PORT/);
		assert.match(compose, /\$\{HTTP_PORT:-80\}:8080/);
		assert.match(env, /^IMAGE=someone\/noname:latest$/m);
		assert.match(env, /^SITE_ADDRESS=:8080$/m);
		assert.match(env, /^SITE_PASSWORD=$/m);
		assert.match(env, /^LOBBY_PATH=\/lobby$/m);
		const before = t.ranges.length, again = await t.run("--yes");
		assert.equal(again.code, 0, again.output);
		assert.equal(t.ranges.length, before);
	}));

test("域名加密码：保留 HTTPS 端口，联机路径随机，密码不显示", () =>
	using({}, async t => {
		const { code, output } = await t.run("--yes", "--skip-media", "--domain", "Game.Example.com", "--password", "a%b!c*123");
		assert.equal(code, 0, output);
		assert.ok(!output.includes("a%b!c*123"));
		assert.match(t.read("docker-compose.yml"), /HTTPS_PORT/);
		const env = t.read(".env");
		assert.match(env, /^SITE_ADDRESS=game\.example\.com$/m);
		assert.match(env, /^SITE_PASSWORD='a%b!c\*123'$/m);
		assert.match(env, /^LOBBY_PATH=\/lobby\/[\w-]{16}$/m);
		assert.deepEqual(t.ranges, []);
	}));

test("下载中断几次会接着下，内容完整", () =>
	using({ interrupt: 3 }, async t => {
		const { code, output } = await t.run("--yes");
		assert.equal(code, 0, output);
		assert.ok(t.ranges.some(r => /:[1-9]/.test(r)), "应当从断开的地方接着下：" + t.ranges.join(" "));
	}));

test("网站不支持接着下：重新下也能完成；总在同一处断开时会停下，不会一直重试", async () => {
	await using({ interrupt: 2, noResume: true }, async t => {
		const { code, output } = await t.run("--yes");
		assert.equal(code, 0, output);
	});
	await using({ interrupt: 1000, noResume: true }, async t => {
		const { code, output } = await t.run("--yes");
		assert.equal(code, 1);
		assert.match(output, /下载失败/);
		assert.ok(t.ranges.length < 15, "重试了 " + t.ranges.length + " 次");
	});
});

test("自己放进来的压缩包直接使用，也不会被删掉", () =>
	using({}, async t => {
		fs.writeFileSync(path.join(t.dir, "noname.full.zip"), t.packs[0]);
		const { code, output } = await t.run("--yes");
		assert.equal(code, 0, output);
		assert.ok(!t.ranges.some(r => r.startsWith("/game")));
		assert.ok(t.has("noname.full.zip"));
	}));

for (const [title, options, expected, args = []] of [
	["内容和官方的不一致", { change: { sha256: "0".repeat(64) } }, /和官方发布的不一致/],
	["压缩包里有跳出目录的路径", { game: { "../../evil.png": "x" } }, /不正常的路径/],
	["网站上没有这个文件", { missing: true }, /下载失败[^]*自己下载/],
	["域名格式不对", {}, /--domain：格式不对/, ["--domain", "http://x"]],
	["密码太短", {}, /--password：要 6 到 72 位/, ["--password", "123"]],
])
	test(`${title}：停下并说明`, () =>
		using(options, async t => {
			const { code, output } = await t.run("--yes", ...args);
			assert.equal(code, 1);
			assert.match(output, expected);
			assert.ok(!t.has("game/.素材版本"));
			assert.ok(!fs.existsSync(path.join(t.dir, "../evil.png")));
		}));

test("不在终端里运行又没有 --yes：说明原因，不会卡住", () =>
	using({}, async t => {
		const { code, output } = await t.run();
		assert.equal(code, 1);
		assert.match(output, /带上 -it/);
	}));
