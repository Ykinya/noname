import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { createAccounts } from "../accounts.ts";
import { createAccountsHttp } from "../accounts-http.ts";

let server, base;
const accounts = createAccounts(":memory:");
before(async () => {
	await accounts.createUser("admin", "admin-pass", "admin");
	const handle = createAccountsHttp(accounts, { lobbyPath: "/lobby", status: async () => ({ rooms: 2 }) });
	server = http.createServer(async (req, res) => (await handle(req, res, new URL(req.url, "http://x"))) || res.end("内容"));
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	base = "http://127.0.0.1:" + server.address().port;
});
after(() => (server.close(), server.closeAllConnections(), accounts.close()));

const call = async (path, { cookie = "", body, method = body ? "POST" : "GET", headers = {} } = {}) => {
	const response = await fetch(base + path, { method, redirect: "manual", headers: { cookie, ...(body && { "X-Noname": "1" }), ...headers }, body: body && JSON.stringify(body) });
	const text = await response.text();
	return { status: response.status, headers: response.headers, cookie: response.headers.get("set-cookie") ?? "", text, data: text.startsWith("{") ? JSON.parse(text) : null };
};
const login = async (name, password) => (await call("/account/login", { body: { name, password } })).cookie.split(";")[0];

test("没登录：网页去登录页，其他一律拒绝；只有登录页和样式能打开", async () => {
	const page = await call("/", { headers: { accept: "text/html" } });
	assert.deepEqual([page.status, page.headers.get("location")], [302, "/login"]);
	for (const path of ["/noname/game/index.js", "/readFile?fileName=x", "/account/start", "/account/whoami", "/account/check", "/account/admin/overview"]) assert.equal((await call(path)).status, 401, path);
	assert.equal((await call("/account/profile", { method: "PATCH", body: { changes: {} } })).status, 401);
	assert.equal((await call("/online/theme.css")).text, "内容");
	const form = await call("/login");
	assert.equal(form.status, 200);
	assert.equal(form.headers.get("x-frame-options"), "DENY");
	assert.equal((await call("/admin")).headers.get("location"), "/login?next=/admin");
});

test("登录凭据：脚本读不到、跨站不带；HTTPS 下只走加密；退出后失效", async () => {
	const plain = await call("/account/login", { body: { name: "admin", password: "admin-pass" } });
	assert.match(plain.cookie, /HttpOnly; SameSite=Lax/);
	assert.doesNotMatch(plain.cookie, /Secure/);
	const secure = await call("/account/login", { body: { name: "admin", password: "admin-pass" }, headers: { "X-Forwarded-Proto": "https" } });
	assert.match(secure.cookie, /Secure/);
	assert.ok(!JSON.stringify(plain.data).includes(plain.cookie.split(/[=;]/)[1]), "凭据只在 Cookie 里");
	const cookie = plain.cookie.split(";")[0];
	assert.equal((await call("/account/check", { cookie })).status, 204);
	await call("/account/logout", { cookie, body: {} });
	assert.equal((await call("/account/check", { cookie })).status, 401);
});

test("没有自定义请求头的提交一律拒绝（挡住别的网站代为提交）", async () => {
	const response = await fetch(base + "/account/login", { method: "POST", body: JSON.stringify({ name: "admin", password: "admin-pass" }) });
	assert.equal(response.status, 403);
	assert.equal(response.headers.get("set-cookie"), null);
});

test("脚本没加载好时提交表单：密码不会进网址，只是回到原页面", async () => {
	for (const [page, cookie] of [["/login", ""], ["/admin", await login("admin", "admin-pass")]]) {
		const { text } = await call(page, { cookie });
		for (const form of text.match(/<form[^>]*>/g).filter(f => !f.includes('method="dialog"'))) assert.match(form, /method="post"/, form);
		const response = await fetch(base + page, { method: "POST", redirect: "manual", headers: { cookie }, body: new URLSearchParams({ password: "x" }) });
		assert.deepEqual([response.status, response.headers.get("location")], [303, page]);
	}
});

test("后台：玩家进不去；管理员光有登录状态也不行，要再输一次密码", async () => {
	await accounts.createUser("player", "player-pass");
	const player = await login("player", "player-pass"), admin = await login("admin", "admin-pass");
	assert.equal((await call("/admin", { cookie: player })).headers.get("location"), "/");
	assert.equal((await call("/account/admin/overview", { cookie: player })).status, 403);
	assert.equal((await call("/account/admin/enter", { cookie: player, body: { password: "player-pass" } })).status, 403);
	assert.equal((await call("/account/admin/overview", { cookie: admin })).status, 401);
	assert.equal((await call("/account/admin/enter", { cookie: admin, body: { password: "wrong" } })).status, 401);
	const { data } = await call("/account/admin/enter", { cookie: admin, body: { password: "admin-pass" } });
	assert.equal(data.status.rooms, 2);
	const headers = { "X-Admin-Token": data.token };
	assert.equal((await call("/account/admin/overview", { cookie: player, headers })).status, 403, "后台凭据只对本人有效");
	assert.ok(!JSON.stringify(data).includes("password"), "不返回密码摘要");
	const bad = await call("/account/admin/settings", { cookie: admin, headers, body: { lobbyUrl: "javascript:alert(1)" } });
	assert.deepEqual([bad.status, bad.data.error], [400, "大厅地址要以 ws:// 或 wss:// 开头"]);
	const saved = await call("/account/admin/settings", { cookie: admin, headers, body: { lobbyUrl: "wss://example.test/lobby", trustLobby: true } });
	assert.equal(saved.data.settings.lobbyUrl, "wss://example.test/lobby");
	const start = (await call("/account/start", { cookie: player })).data;
	assert.deepEqual([start.lobbyUrl, start.trustLobby, start.profile.connect_nickname], ["wss://example.test/lobby", true, "player"]);
	assert.equal(start.onlineKey, (await call("/account/whoami", { cookie: player })).data.onlineKey);
});

test("资料：只能改自己的；重置后回到新账号的样子", async () => {
	await accounts.createUser("alice", "alice-pass");
	await accounts.createUser("bobby", "bobby-pass");
	const alice = await login("alice", "alice-pass"), bob = await login("bobby", "bobby-pass");
	await call("/account/profile", { method: "PATCH", cookie: alice, body: { changes: { connect_nickname: "阿丽", game_speed: "fast" } } });
	assert.equal((await call("/account/start", { cookie: alice })).data.profile.connect_nickname, "阿丽");
	assert.equal((await call("/account/start", { cookie: bob })).data.profile.connect_nickname, "bobby");
	await call("/account/profile", { method: "PATCH", cookie: alice, body: { reset: true } });
	assert.deepEqual(Object.keys((await call("/account/start", { cookie: alice })).data.profile).sort(), ["connect_nickname", "image_background"]);
});
