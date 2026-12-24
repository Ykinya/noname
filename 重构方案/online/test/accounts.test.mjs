import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createAccounts } from "../accounts.ts";

const open = (options = {}) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-")), file = path.join(dir, "a.db"), clock = { t: 1_800_000_000_000 };
	const a = createAccounts(file, { now: () => clock.t, ...options });
	return { a, file, clock, clean: () => (a.close(), fs.rmSync(dir, { recursive: true, force: true })) };
};
const using = body => async () => {
	const t = open();
	try {
		await body(t);
	} finally {
		t.clean();
	}
};
const rejects = (promise, pattern, status) => assert.rejects(async () => promise, e => (assert.match(e.message, pattern), status && assert.equal(e.status, status), true));

test("建账号、登录、退出；账号名不分大小写、不能重复", using(async ({ a }) => {
	const user = await a.createUser("曹操Cao", "secret1");
	assert.equal(user.role, "player");
	await rejects(a.createUser("曹操cao", "secret1"), /已经有人用了/, 409);
	const { token } = await a.login("曹操CAO", "secret1");
	assert.equal(a.authenticate(token).id, user.id);
	a.logout(token);
	assert.equal(a.authenticate(token), null);
	assert.equal(a.authenticate("假的"), null);
	assert.equal(a.authenticate(undefined), null);
	for (const name of ["a", "有 空格", "<b>x</b>", "x".repeat(17), null]) await rejects(a.createUser(name, "secret1"), /账号名/);
	await rejects(a.createUser("liubei", "12345"), /密码要 6/);
}));

test("数据库里找不到明文密码和登录凭据", using(async ({ a, file }) => {
	await a.createUser("liubei", "my-plain-password");
	const { token } = await a.login("liubei", "my-plain-password");
	const raw = [file, file + "-wal"].filter(f => fs.existsSync(f)).map(f => fs.readFileSync(f, "latin1")).join("");
	assert.ok(raw.includes("liubei"));
	assert.ok(!raw.includes("my-plain-password") && !raw.includes(token));
}));

test("试密码会越来越慢；换个账号不受影响；等够时间又能登录", using(async ({ a, clock }) => {
	await a.createUser("sunquan", "secret1");
	await a.createUser("zhouyu", "secret1");
	for (let i = 0; i < 5; i++) await rejects(a.login("sunquan", "wrong"), /不对/, 401);
	await rejects(a.login("sunquan", "secret1"), /秒后再试/, 429);
	assert.ok((await a.login("zhouyu", "secret1")).token);
	clock.t += 6000;
	assert.ok((await a.login("sunquan", "secret1")).token);
	// 不存在的账号给出同样的提示
	await rejects(a.login("nobody", "secret1"), /账号或密码不对/, 401);
}));

test("邀请码：默认必须有，用完失效；可改成开放或关闭注册", using(async ({ a }) => {
	await rejects(a.register("p1", "secret1", ""), /邀请码不对/, 403);
	const [{ code }] = a.createInvite(2, "给朋友");
	assert.match(code, /^[A-Z2-9]{8}$/);
	assert.ok((await a.register("p1", "secret1", code.toLowerCase())).token, "大小写都行");
	await rejects(a.register("p1", "secret1", code), /已经有人用了/);
	assert.equal(a.invites()[0].usesLeft, 1, "注册失败不扣次数");
	await a.register("p2", "secret1", code);
	await rejects(a.register("p3", "secret1", code), /用完/);
	a.saveSettings({ registration: "open" });
	assert.ok(await a.register("p3", "secret1"));
	a.saveSettings({ registration: "closed" });
	await rejects(a.register("p4", "secret1"), /不开放注册/, 403);
	const last = a.createInvite(1)[0].code;
	a.saveSettings({ registration: "invite" });
	const both = await Promise.allSettled([a.register("q1", "secret1", last), a.register("q2", "secret1", last)]);
	assert.equal(both.filter(r => r.status === "fulfilled").length, 1, "同时抢最后一次，只有一个成功");
	assert.equal(a.users().filter(u => /^q/.test(u.name)).length, 1);
}));

test("资料：每个账号各自独立；跟设备有关的不存；有大小上限；新账号带默认值", using(async ({ a }) => {
	a.saveSettings({ defaultBackground: "taoyuan_bg" });
	const x = await a.createUser("guanyu", "secret1"), y = await a.createUser("zhangfei", "secret1");
	assert.deepEqual(a.profile(x.id), { connect_nickname: "guanyu", image_background: "taoyuan_bg" });
	assert.equal(a.saveProfile(x.id, { connect_nickname: "关羽", connect_avatar: "re_guanyu", mode_config: { identity: { player_number: "8" } }, phonelayout: true, last_ip: "wss://x", tmp_user_roomId: "1", mode: "connect" }), 3);
	assert.equal(a.profile(x.id).connect_nickname, "关羽");
	assert.deepEqual(a.profile(x.id).mode_config, { identity: { player_number: "8" } });
	assert.equal(a.profile(x.id).phonelayout, undefined);
	assert.equal(a.profile(y.id).connect_nickname, "zhangfei");
	a.saveProfile(x.id, { connect_avatar: null });
	assert.equal(a.profile(x.id).connect_avatar, undefined);
	const before = a.profile(x.id);
	assert.throws(() => a.saveProfile(x.id, Object.fromEntries(Array.from({ length: 12 }, (_, i) => ["k" + i, "x".repeat(60_000)]))), /太多/);
	assert.deepEqual(a.profile(x.id), before, "超出上限时整批不生效");
}));

test("改密码：要核对原密码，其他设备要重新登录，本机不用", using(async ({ a }) => {
	const user = await a.createUser("zhaoyun", "secret1");
	const here = (await a.login("zhaoyun", "secret1")).token, there = (await a.login("zhaoyun", "secret1")).token;
	await rejects(a.changePassword(user.id, "wrong", "secret2", here), /原来的密码不对/);
	await a.changePassword(user.id, "secret1", "secret2", here);
	assert.ok(a.authenticate(here));
	assert.equal(a.authenticate(there), null);
	await rejects(a.login("zhaoyun", "secret1"), /不对/);
	assert.ok(await a.login("zhaoyun", "secret2"));
}));

test("后台：停用立即踢下线；唯一的管理员不能停用、删除、降级；删账号连资料一起删", using(async ({ a }) => {
	assert.equal(a.hasAdmin(), false);
	const admin = await a.createUser("admin", "secret1", "admin"), p = await a.createUser("lvbu", "secret1");
	assert.equal(a.hasAdmin(), true);
	const { token } = await a.login("lvbu", "secret1");
	a.updateUser(p.id, { disabled: true });
	assert.equal(a.authenticate(token), null);
	await rejects(a.login("lvbu", "secret1"), /已被停用/, 403);
	for (const act of [() => a.updateUser(admin.id, { disabled: true }), () => a.updateUser(admin.id, { role: "player" }), () => a.deleteUser(admin.id)]) assert.throws(act, /唯一的管理员/);
	a.updateUser(p.id, { disabled: false, role: "admin" });
	a.updateUser(admin.id, { role: "player" });
	a.deleteUser(admin.id);
	assert.deepEqual(a.profile(admin.id), {});
	assert.throws(() => a.saveSettings({ lobbyUrl: "http://x" }), /ws:\/\//);
	assert.throws(() => a.saveSettings({ secret: "x" }), /设置不对/);
	assert.equal(a.saveSettings({ lobbyUrl: "wss://a.example/lobby" }).lobbyUrl, "wss://a.example/lobby");
}));

test("登录状态会过期，常来就自动延长；联机身份固定且互不相同；重开数据库都还在", async () => {
	const t = open();
	const user = await t.a.createUser("machao", "secret1"), other = await t.a.createUser("huangzhong", "secret1");
	const { token } = await t.a.login("machao", "secret1");
	t.clock.t += 50 * 86_400_000;
	assert.ok(t.a.authenticate(token));
	t.clock.t += 50 * 86_400_000;
	assert.ok(t.a.authenticate(token), "上次来过，所以延长了");
	const key = t.a.onlineKey(user.id);
	assert.notEqual(key, t.a.onlineKey(other.id));
	t.a.close();
	const again = createAccounts(t.file, { now: () => t.clock.t });
	assert.equal(again.onlineKey(user.id), key);
	assert.ok(again.authenticate(token));
	t.clock.t += 61 * 86_400_000;
	assert.equal(again.authenticate(token), null, "太久没来");
	again.close();
	fs.rmSync(path.dirname(t.file), { recursive: true, force: true });
});
