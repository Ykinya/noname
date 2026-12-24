// 用本机假服务器和假令牌测试 publish.mjs，不连外网。运行：npm test
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sodium from "libsodium-wrappers";

await sodium.ready;
const git = ["D:/py+nodejs/git/PortableGit/cmd/git.exe"].find(f => fs.existsSync(f)) ?? "git";
const GITHUB_TOKEN = "ghp_" + "a1B2".repeat(9), DOCKER_TOKEN = "dckr_pat_" + "Zz9_".repeat(6), JWT = "fake-jwt-value-123456";

async function setup({ scopes = "repo, workflow", github = null, docker = null, dockerFile = `testuser\n${DOCKER_TOKEN}\n`, conclusion = "success", refuseImage = false, refusePrivacy = false, refuseOverview = false } = {}) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "publish-test-"));
	const repo = path.join(dir, "repo"), remote = path.join(dir, "remote.git"), credentials = path.join(dir, "cred");
	const g = (...args) => execFileSync(git, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	g("init", "-q", "--bare", remote);
	g("init", "-q", "-b", "main", repo);
	fs.writeFileSync(path.join(repo, "a.txt"), "1");
	g("-C", repo, "add", "-A");
	g("-C", repo, "-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-qm", "first");
	g("-C", repo, "branch", "refactor");
	g("-C", repo, "tag", "original");
	fs.mkdirSync(credentials);
	fs.writeFileSync(path.join(credentials, "GitHub_api.txt"), `\uFEFF${GITHUB_TOKEN}\r\n`);
	fs.writeFileSync(path.join(credentials, "docker.txt"), dockerFile);

	const pair = sodium.crypto_box_keypair(), state = { github, docker, secrets: {}, variable: null, calls: [] };
	const server = http.createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = raw ? JSON.parse(raw) : null, key = `${req.method} ${req.url.split("?")[0]}`;
		const send = (status, data, headers = {}) => res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(typeof data === "string" ? data : JSON.stringify(data ?? {}));
		state.calls.push(key);
		// 没登录的人只看得到公开的
		if (!req.headers.authorization && key === "GET /github/repos/tester/noname") return state.github?.private === false ? send(200, state.github) : send(404);
		if (!req.headers.authorization && key === "GET /docker/v2/repositories/testuser/noname/") return state.docker?.is_private === false ? send(200, state.docker) : send(404);
		if (key === "GET /docker/v2/repositories/testuser/noname/") return state.docker ? send(200, state.docker) : send(404);
		if (key === "PATCH /docker/v2/repositories/testuser/noname/" && body.full_description) return refuseOverview || req.headers.authorization !== `Bearer ${JWT}` ? send(403, { message: "insufficient scope" }) : (Object.assign(state.docker, body), send(200));
		if (req.url.startsWith("/docker/v2/repositories/")) return refusePrivacy || req.headers.authorization !== `Bearer ${JWT}` ? send(403) : ((state.docker.is_private = body.is_private), send(200));
		if (req.url.startsWith("/github/") && req.headers.authorization !== `Bearer ${GITHUB_TOKEN}`) return send(401);
		if (req.url.startsWith("/docker/v2/namespaces") && req.headers.authorization !== `Bearer ${JWT}`) return send(401);
		if (key === "GET /github/user") return send(200, { login: "tester" }, { "x-oauth-scopes": scopes });
		if (key === "GET /github/repos/tester/noname") return state.github ? send(200, state.github) : send(404);
		if (key === "POST /github/user/repos") return (state.github = { private: body.private }), send(201, state.github);
		if (key === "PATCH /github/repos/tester/noname") return (state.github.private = body.private), send(200, state.github);
		if (/^GET .*\/commits\//.test(key)) return send(state.github?.foreign ? 422 : state.github?.knows ? (key.endsWith(state.github.knows) ? 200 : 422) : state.github?.ours ? 200 : 409);
		if (/public-key$/.test(key)) return send(200, { key_id: "1", key: sodium.to_base64(pair.publicKey, sodium.base64_variants.ORIGINAL) });
		if (/^PUT .*\/secrets\//.test(key)) return (state.secrets[key.split("/").pop()] = sodium.to_string(sodium.crypto_box_seal_open(sodium.from_base64(body.encrypted_value, sodium.base64_variants.ORIGINAL), pair.publicKey, pair.privateKey))), send(201);
		if (/^POST .*\/variables$/.test(key)) return state.variable ? send(409) : ((state.variable = body.value), send(201));
		if (/^PATCH .*\/variables\//.test(key)) return (state.variable = body.value), send(204, "");
		if (/\/actions\/runs$/.test(key)) return send(200, { workflow_runs: [{ id: 7, status: "completed", conclusion }] });
		if (/\/runs\/7\/jobs$/.test(key)) return send(200, { jobs: [{ id: 1, name: "test", conclusion, steps: [{ name: "单元测试", conclusion }] }] });
		if (/\/jobs\/1\/logs$/.test(key)) return send(200, `日志 ${DOCKER_TOKEN}`);
		if (key === "POST /docker/v2/auth/token") return body.identifier === "testuser" && body.secret === DOCKER_TOKEN ? send(200, { access_token: JWT }) : send(401);
		if (key === "GET /docker/v2/namespaces/testuser/repositories/noname") return state.docker ? send(200, state.docker) : send(404);
		if (key === "POST /docker/v2/namespaces/testuser/repositories") return refuseImage ? send(403, { message: "access denied" }) : ((state.docker = { is_private: body.is_private }), send(201, state.docker));
		send(500, { message: "没想到的请求 " + key });
	});
	await new Promise(r => server.listen(0, "127.0.0.1", r));
	const run = (args = ["--yes"], input = "") =>
		new Promise(resolve => {
			const child = spawn(process.execPath, [path.join(import.meta.dirname, "publish.mjs"), ...args], { env: { ...process.env, CREDENTIALS_DIR: credentials, PUBLISH_REPO: repo, PUBLISH_FAKE: `http://127.0.0.1:${server.address().port}`, PUBLISH_FAKE_REMOTE: remote } });
			let output = "";
			child.stdout.on("data", d => (output += d));
			child.stderr.on("data", d => (output += d));
			child.stdin.end(input);
			child.on("exit", code => resolve({ code, output }));
		});
	const clean = () => (server.close(), server.closeAllConnections(), fs.rmSync(dir, { recursive: true, force: true }));
	return { state, run, clean, g, repo, remote };
}
const noLeak = text => [GITHUB_TOKEN, DOCKER_TOKEN, JWT].forEach(s => assert.ok(!text.includes(s), "输出里出现了令牌"));
const wrote = calls => calls.filter(c => /^(POST|PUT|PATCH)/.test(c) && !/auth\/token/.test(c));

test("从零开始：建私有仓库、存加密令牌、推送；再运行一次也正常", async () => {
	const t = await setup();
	try {
		const { code, output } = await t.run();
		assert.equal(code, 0, output);
		noLeak(output);
		assert.equal(t.state.github.private, true);
		assert.equal(t.state.docker.is_private, true);
		assert.deepEqual(t.state.secrets, { DOCKERHUB_USERNAME: "testuser", DOCKERHUB_TOKEN: DOCKER_TOKEN });
		assert.equal(t.state.variable, "testuser/noname");
		assert.match(t.g("-C", t.remote, "for-each-ref", "--format=%(refname)"), /refs\/heads\/main\nrefs\/heads\/refactor\nrefs\/tags\/original/);
		noLeak(fs.readFileSync(path.join(t.repo, ".git/config"), "utf8"));
		noLeak(fs.readFileSync(path.join(t.repo, ".publish/test.log"), "utf8"));
		const again = await t.run();
		assert.equal(again.code, 0, again.output);
	} finally {
		t.clean();
	}
});

test("--public：推送后两边都公开；之后不带参数再运行也不会变回去或被拦下", async () => {
	const t = await setup({ github: { private: true, ours: true }, docker: { is_private: true } });
	try {
		const { code, output } = await t.run(["--public", "--yes"]);
		assert.equal(code, 0, output);
		assert.match(output, /改成公开：任何人/);
		assert.match(output, /GitHub 已公开[^]*Docker Hub 已公开/);
		assert.equal(t.state.github.private, false);
		assert.equal(t.state.docker.is_private, false);
		const again = await t.run();
		assert.equal(again.code, 0, again.output);
		assert.equal(t.state.github.private, false);
	} finally {
		t.clean();
	}
});

test("同步 Docker Hub 的使用说明；没变就不重复提交；不让改时说明怎么手动贴，且不影响推送", async () => {
	const t = await setup();
	try {
		const { code, output } = await t.run();
		assert.equal(code, 0, output);
		assert.match(output, /使用说明已更新/);
		assert.match(t.state.docker.full_description, /testuser\/noname setup/);
		assert.ok(!t.state.docker.full_description.includes("makotokids"));
		assert.ok(t.state.docker.description.length <= 100 && Buffer.byteLength(t.state.docker.full_description) < 25_000);
		assert.equal(t.state.docker.is_private, true);
		const before = t.state.calls.filter(c => c.startsWith("PATCH /docker")).length;
		assert.match((await t.run()).output, /使用说明已是最新/);
		assert.equal(t.state.calls.filter(c => c.startsWith("PATCH /docker")).length, before);
	} finally {
		t.clean();
	}
	const blocked = await setup({ refuseOverview: true });
	try {
		const { code, output } = await blocked.run();
		assert.equal(code, 0, output);
		assert.match(output, /可以自己贴/);
	} finally {
		blocked.clean();
	}
});

test("不带 --public 不会公开；Docker Hub 不让改时说明怎么手动改", async () => {
	const t = await setup({ github: { private: true, ours: true }, docker: { is_private: true }, refusePrivacy: true });
	try {
		assert.equal((await t.run()).code, 0);
		assert.equal(t.state.github.private, true);
		const { code, output } = await t.run(["--public", "--yes"]);
		assert.equal(code, 0, output);
		assert.match(output, /点 Make public/);
		assert.equal(t.state.docker.is_private, true);
	} finally {
		t.clean();
	}
});

test("--replace-history：替换自己的旧历史；网上有别人的提交时停下", async () => {
	const t = await setup({ github: { private: true, ours: true }, docker: { is_private: true } });
	const commit = (dir, message, ...more) => t.g("-C", dir, "-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-q", "--allow-empty", "-m", message, ...more);
	try {
		t.g("-C", t.repo, "checkout", "-q", "refactor");
		commit(t.repo, "带署名");
		assert.equal((await t.run()).code, 0);
		commit(t.repo, "去掉署名", "--amend");
		const mine = t.g("-C", t.repo, "rev-parse", "refactor"), online = () => t.g("-C", t.remote, "rev-parse", "refactor");
		// 不带参数：git 拒绝，网上不变
		assert.equal((await t.run()).code, 1);
		assert.notEqual(online(), mine);
		const { code, output } = await t.run(["--replace-history", "--yes"]);
		assert.equal(code, 0, output);
		assert.match(output, /用本地的提交历史替换网上的/);
		assert.equal(online(), mine);
		// 连最早的提交和标签也重写（例如改作者），旧的留在本地备份分支里
		t.g("-C", t.repo, "branch", "backup", "original");
		const oldest = t.g("-C", t.repo, "rev-parse", "original");
		t.state.github.knows = oldest;
		t.g("-C", t.repo, "checkout", "-q", "main");
		commit(t.repo, "first", "--amend", "--date=2020-01-01T00:00:00Z");
		t.g("-C", t.repo, "tag", "-f", "original");
		t.g("-C", t.repo, "branch", "-f", "refactor", "main");
		assert.equal((await t.run()).code, 1, "不带参数时认不出旧仓库，应当停下");
		const all = await t.run(["--replace-history", "--yes"]);
		assert.equal(all.code, 0, all.output);
		const newest = t.g("-C", t.repo, "rev-parse", "original");
		assert.notEqual(newest, oldest);
		assert.deepEqual(["main", "refactor", "original"].map(r => t.g("-C", t.remote, "rev-parse", r)), [newest, newest, newest]);
		assert.doesNotMatch(t.g("-C", t.remote, "for-each-ref", "--format=%(refname)"), /backup/);
		// 别人在网上推了新提交
		const other = path.join(t.repo, "../other");
		t.g("clone", "-q", "-b", "refactor", t.remote, other);
		commit(other, "别人的提交");
		t.g("-C", other, "push", "-q", "origin", "refactor");
		const theirs = online(), blocked = await t.run(["--replace-history", "--yes"]);
		assert.equal(blocked.code, 1);
		assert.match(blocked.output, /这台电脑上没有的提交/);
		assert.equal(online(), theirs);
	} finally {
		t.clean();
	}
});

test("没确认就什么都不做", async () => {
	const t = await setup();
	try {
		const { code, output } = await t.run([], "n\n");
		assert.equal(code, 1);
		assert.match(output, /什么都没做/);
		assert.deepEqual(wrote(t.state.calls), []);
	} finally {
		t.clean();
	}
});

for (const [title, options, expected] of [
	["令牌缺权限", { scopes: "repo" }, /缺少权限：workflow/],
	["GitHub 上已有同名公开仓库", { github: { private: false } }, /已有公开仓库/],
	["GitHub 上已有别的项目", { github: { private: true, foreign: true } }, /不是这个项目/],
	["Docker Hub 上已有同名公开仓库", { docker: { is_private: false } }, /已有公开的/],
	["Docker Hub 令牌不对", { dockerFile: `username: wronguser\n${DOCKER_TOKEN}` }, /登录失败/],
	["凭证文件里没有 Docker 令牌", { dockerFile: "testuser 123456" }, /没有找到 Docker Hub 令牌/],
])
	test(`${title}：停下，不改动任何东西`, async () => {
		const t = await setup(options);
		try {
			const { code, output } = await t.run();
			assert.equal(code, 1);
			assert.match(output, expected);
			noLeak(output);
			assert.deepEqual(wrote(t.state.calls), []);
			assert.equal(t.g("-C", t.remote, "for-each-ref"), "");
		} finally {
			t.clean();
		}
	});

test("Docker Hub 不让建仓库：说明怎么手动建，不推送代码", async () => {
	const t = await setup({ refuseImage: true });
	try {
		const { code, output } = await t.run();
		assert.equal(code, 1);
		assert.match(output, /手动建一个私有仓库/);
		assert.equal(t.g("-C", t.remote, "for-each-ref"), "");
	} finally {
		t.clean();
	}
});

test("认得 docker login 命令的写法；构建失败时保存日志", async () => {
	const t = await setup({ dockerFile: `docker login -u testuser -p ${DOCKER_TOKEN}`, conclusion: "failure" });
	try {
		const { code, output } = await t.run();
		assert.equal(code, 1);
		assert.match(output, /停在：单元测试/);
		assert.match(fs.readFileSync(path.join(t.repo, ".publish/result.txt"), "utf8"), /✖ test/);
		noLeak(output);
	} finally {
		t.clean();
	}
});
