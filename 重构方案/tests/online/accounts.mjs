// 账号：真实浏览器走一遍注册、登录、自动进大厅、换设备载入资料、换账号不串、重置、后台。
// 用法：node accounts.mjs [截图目录]
import path from "node:path";
import { createAccounts } from "../../online/accounts.ts";
import { createGateway } from "../../online/gateway.ts";
import { launch } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const out = process.argv[2];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a);
const accounts = createAccounts(":memory:");
let site;
const gateway = createGateway({
	port: 0,
	identify: async cookie => {
		const response = await fetch(`http://127.0.0.1:${site.filesPort}/account/whoami`, { headers: { cookie: cookie ?? "" } });
		return response.ok ? (await response.json()).onlineKey : null;
	},
});
const gatewayPort = await gateway.start();
site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR ?? "D:/claude/noname", gatewayPort, accounts, gatewayStatus: async () => (await fetch(`http://127.0.0.1:${gatewayPort}/healthz`)).json() });
await accounts.createUser("admin", "admin-pass", "admin");

const pages = [];
const open = async (options = {}) => {
	const page = await launch({ images: !!out, ...options });
	pages.push(page);
	page.onDialog = text => !/邀请链接/.test(text);
	page.js = async expression => {
		const { result, exceptionDetails } = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
		if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
		return result.value;
	};
	page.wait = async (expression, what, ms = 30_000) => {
		for (const end = Date.now() + ms; !(await page.js(`!!(${expression})`).catch(() => false)); await sleep(100)) if (Date.now() > end) throw new Error(`等待超时：${what}\n${await page.js("location.href + ' ' + document.body.innerText.slice(0, 300)")}\n${page.errors.slice(-3).join("\n")}`);
	};
	page.fill = values => page.js(`for (const [name, value] of Object.entries(${JSON.stringify(values)})) document.querySelector(\`form [name="\${name}"]\`).value = value`);
	page.shot = async name => out && (await sleep(500), await page.screenshot(path.join(out, name + ".png")));
	page.login = async (name, password) => {
		await page.wait("location.pathname === '/login' && document.getElementById('form')", "登录页");
		await page.fill({ name, password });
		await page.js("document.getElementById('submit').click()");
	};
	page.home = () => page.wait("document.querySelectorAll('#noname-home .ng-mode').length >= 11", "主界面", 40_000);
	page.hall = async () => {
		await page.home();
		await page.js("document.querySelector('#noname-home [data-mode=connect]').click()");
		await page.until("game.onlinehall && ui.rooms", "进大厅", 40_000);
	};
	return page;
};
const phone = { width: 390, height: 844, mobile: true };
const result = {};
let bad = 1;
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 170_000).unref();
try {
	const [admin, first, second] = await Promise.all([open(), open(), open()]);
	// ── 后台 ──
	await admin.goto(site.url + "/admin");
	await admin.login("admin", "admin-pass");
	await admin.wait("location.pathname === '/admin' && document.getElementById('gate')", "登录后回到后台");
	await admin.js("(document.querySelector('#gate [name=password]').value = 'admin-pass', document.querySelector('#gate button').click())");
	await admin.wait("!document.getElementById('app').hidden", "进入后台");
	await admin.js("(document.querySelector('#site [name=notice]').value = '周六晚八点开局', document.querySelector('#site button').click())");
	await sleep(500);
	await admin.js("document.querySelector('#invite button').click()");
	await admin.wait("document.querySelector('#invites code')", "生成邀请码");
	const code = await admin.js("document.querySelector('#invites code').textContent");
	await admin.shot("后台");
	log("后台可用");

	// ── 注册 ──
	await first.goto(site.url);
	await first.wait("location.pathname === '/login' && !document.getElementById('notice').hidden", "没登录时转到登录页");
	result.没登录先去登录页 = true;
	await first.shot("登录页");
	await first.js("document.getElementById('tab-register').click()");
	const register = async invite => {
		await first.fill({ name: "赵子龙", password: "zilong-pass", again: "zilong-pass", invite });
		await first.js("document.getElementById('submit').click()");
	};
	await register("AAAAAAAA");
	await first.wait("/邀请码不对/.test(document.getElementById('error').textContent)", "提示邀请码不对");
	result.邀请码不对注册不了 = accounts.users().length === 1;
	await register(code);
	await first.hall();
	result.注册后先到主界面再进大厅 = true;
	result.只问一次是否信任 = first.dialogs.filter(d => /是否要信任/.test(d)).length === 1 && !first.dialogs.some(d => /邀请链接/.test(d));
	result.昵称是账号名 = (await first.run("return get.connectNickname()")) === "赵子龙";
	await first.shot("进入大厅");
	log("注册并进大厅");

	// ── 游戏里的账号页、开房界面 ──
	const press = "const press = n => n.dispatchEvent(new MouseEvent('click', { bubbles: true }));";
	await first.run("document.getElementById('noname-settings-button').click()");
	await first.run(press + " press([...ui.menuContainer.querySelectorAll('.menu-tab > div')].find(d => d.textContent === '账号'));");
	await first.until("/账号：赵子龙/.test(ui.menuContainer.textContent)", "账号页");
	await first.shot("账号页");
	await first.run("const [name] = document.querySelectorAll('.ng-account form'); name.querySelector('input').value = '子龙'; name.requestSubmit();");
	await first.run("const form = document.querySelectorAll('.ng-account form')[1], [a, b, c] = form.querySelectorAll('input'); a.value = 'zilong-pass'; b.value = c.value = 'zilong-new'; form.requestSubmit();");
	await first.until("/已修改/.test(document.querySelector('.ng-account').textContent)", "改密码");
	result.账号页能改昵称和密码 = (await first.run("return lib.config.connect_nickname")) === "子龙" && !!(await accounts.login("赵子龙", "zilong-new"));
	await accounts.setPassword(2, "zilong-pass", (await first.send("Network.getCookies")).cookies.find(c => c.name === "noname_session").value);
	await first.run("ui.menuContainer.querySelector('.ng-settings-close').click()");
	await first.run(press + " press([...document.querySelectorAll('.menubutton')].find(d => d.textContent === '创建房间' && d.offsetParent && !d.closest('.ng-full')));");
	await first.until("ui.connectMenuContainer && !ui.connectMenuContainer.classList.contains('hidden')", "开房界面");
	await first.shot("创建房间");
	await first.run(press + " press(ui.connectMenuContainer.querySelector('.menubutton.round'));");
	await first.until("_status.waitingForPlayer && game.roomId", "房间建好");
	result.开房界面能用 = await first.run("return ui.connectMenuContainer.classList.contains('hidden')");
	await first.shot("房间");
	await first.goto(site.url);
	await first.hall();
	log("开房");

	// ── 改设置，另一台设备登录后自动载入 ──
	await first.run("game.saveConfig('connect_nickname', '常山赵云'); game.saveConfig('connect_avatar', 'zhaoyun'); game.saveConfig('image_background', 'taoyuan_bg'); game.saveConfig('player_number', '5', 'identity'); game.saveConfig('ui_zoom', 'big');");
	for (let i = 0; i < 50 && accounts.profile(2).connect_avatar !== "zhaoyun"; i++) await sleep(100);
	const saved = accounts.profile(2);
	result.设置存到账号 = saved.connect_nickname === "常山赵云" && saved.player_number_mode_config_identity === "5" && saved.ui_zoom === undefined;
	await second.goto(site.url);
	await second.login("赵子龙", "zilong-pass");
	await second.hall();
	result.换设备自动载入 = await second.run("return lib.config.connect_nickname === '常山赵云' && lib.config.connect_avatar === 'zhaoyun' && lib.config.image_background === 'taoyuan_bg' && lib.config.mode_config.identity.player_number === '5'");
	log("换设备载入");

	// ── 改完马上关页面也不丢 ──
	await second.run("game.saveConfig('game_speed', 'vvfast')");
	await second.goto(site.url);
	await second.hall();
	result.改完马上离开也不丢 = accounts.profile(2).game_speed === "vvfast" && (await second.run("return lib.config.game_speed")) === "vvfast";

	// ── 同一台设备换账号 ──
	await accounts.createUser("路人甲", "passer-pass");
	await second.js("fetch('/account/logout', { method: 'POST', headers: { 'X-Noname': '1' }, body: '{}' }).then(() => location.href = '/')");
	await second.login("路人甲", "passer-pass");
	await second.hall();
	result.换账号不串设置 = await second.run("return lib.config.connect_nickname === '路人甲' && lib.config.connect_avatar !== 'zhaoyun' && lib.config.image_background === 'planetarian_bg' && lib.config.mode_config.identity.player_number !== '5'");
	await sleep(2000);
	result.原账号没被改 = accounts.profile(2).connect_nickname === "常山赵云";
	log("换账号");

	// ── 重置游戏 ──
	await second.run("game.saveConfig('connect_nickname', '要被重置')");
	await sleep(2500);
	await second.run("localStorage.clear(); indexedDB.deleteDatabase(lib.configprefix + 'data'); setTimeout(() => location.reload(), 0)");
	await sleep(1500);
	await second.hall();
	result.重置后不再载入旧设置 = (await second.run("return lib.config.connect_nickname")) === "路人甲";
	log("重置");

	// ── 后台改大厅地址：用默认地址的玩家跟着换；停用账号 ──
	await admin.js("(document.querySelector('#lobby [name=lobbyUrl]').value = 'wss://example.test/other', document.querySelector('#lobby button').click())");
	await sleep(700);
	await second.goto(site.url);
	await second.home();
	result.后台改地址后跟着换 = await second.run("return !game.onlinehall && lib.config.last_ip === 'wss://example.test/other'");
	await second.run("game.saveConfig('last_ip', 'wss://example.test/mine')");
	await second.goto(site.url);
	await second.home();
	result.自己连过的地址不被改掉 = await second.run("return lib.config.last_ip === 'wss://example.test/mine'");
	accounts.saveSettings({ lobbyUrl: "" });
	accounts.updateUser(accounts.findUser("路人甲").id, { disabled: true });
	await second.goto(site.url);
	await second.wait("location.pathname === '/login'", "停用后要重新登录");
	result.停用立即生效 = true;

	if (out) {
		const small = await open(phone);
		await small.goto(site.url + "/admin");
		await small.wait("location.pathname === '/login' && !document.getElementById('notice').hidden", "登录页");
		await small.shot("登录页-手机");
		await small.login("admin", "admin-pass");
		await small.wait("document.getElementById('gate')", "后台");
		await small.js("(document.querySelector('#gate [name=password]').value = 'admin-pass', document.querySelector('#gate button').click())");
		await small.wait("!document.getElementById('app').hidden", "进入后台");
		result.手机上后台不用横向滚动 = await small.js("document.documentElement.scrollWidth <= innerWidth");
		await small.shot("后台-手机");
	}
	const errors = pages.flatMap(p => p.errors);
	result.页面报错 = errors.length;
	errors.slice(0, 5).forEach(e => log("报错", e.slice(0, 300)));
	bad = Object.values(result).includes(false) || errors.length ? 1 : 0;
} catch (error) {
	console.log(error.message);
}
log(bad ? "✖" : "✔", JSON.stringify(result));
await Promise.all(pages.map(p => p.close().catch(() => {})));
site.close();
await gateway.stop();
process.exit(bad);
