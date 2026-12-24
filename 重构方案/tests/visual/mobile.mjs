// 手机流程：竖屏登录 → 提示横屏 → 横过来 → 大厅 → 开房 → 房间。每一步检查按钮够大、点得到、不出屏幕。
// 用法：node mobile.mjs [截图目录]
import path from "node:path";
import { createAccounts } from "../../online/accounts.ts";
import { createGateway } from "../../online/gateway.ts";
import { launch } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const out = process.argv[2];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const accounts = createAccounts(":memory:");
await accounts.createUser("admin", "admin-pass", "admin");
await accounts.createUser("手机玩家", "phone-pass");
const gateway = createGateway({ port: 0 });
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR ?? "D:/claude/noname", gatewayPort: await gateway.start(), accounts });
const page = await launch({ images: !!out, width: 390, height: 844, mobile: true });
page.onDialog = text => !/邀请链接/.test(text);
let width = 390, height = 844;
const turn = async landscape => {
	[width, height] = landscape ? [844, 390] : [390, 844];
	await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true, screenOrientation: { type: landscape ? "landscapePrimary" : "portraitPrimary", angle: landscape ? 90 : 0 } });
	await sleep(900);
};
const js = async expression => (await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
const wait = async (expression, what, ms = 30_000) => {
	for (const end = Date.now() + ms; !(await js(`!!(${expression})`).catch(() => false)); await sleep(100)) if (Date.now() > end) throw new Error("等待超时：" + what);
};
const shot = async name => out && (await sleep(300), await page.screenshot(path.join(out, name + ".png")));
/** 真实的触摸 */
const tap = async find => {
	const point = await js(`(() => { const n = ${find}; if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
	if (!point) throw new Error("找不到要点的东西：" + find);
	await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: point.x, y: point.y }] });
	await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	await sleep(500);
	return point;
};
const result = {}, problems = [];
let bad = 1;
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 90_000).unref();
/** 屏幕上看得见的按钮，按真实像素检查 */
const check = async (stage, selector) => {
	const list = JSON.parse(await js(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(selector)})].filter(n => n.checkVisibility({ opacityProperty: true, visibilityProperty: true })).map(n => { const r = n.getBoundingClientRect(), s = visualViewport.scale, t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { text: (n.textContent.trim() || n.id || n.className).slice(0, 8), w: r.width * s, h: r.height * s, right: r.right * s, bottom: r.bottom * s, x: r.x * s, y: r.y * s, reach: n.contains(t) }; }).filter(b => b.bottom > 0 && b.y < ${height}))`));
	for (const b of list) {
		if (b.h < 32) problems.push(`${stage}：${b.text} 只有 ${b.h.toFixed(0)} 像素高`);
		if (!b.reach) problems.push(`${stage}：${b.text} 被盖住`);
		if (b.x < -1 || b.right > width + 1 || b.bottom > height + 1) problems.push(`${stage}：${b.text} 超出屏幕`);
	}
	return list.map(b => b.text);
};
try {
	await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
	await turn(false);
	await page.goto(site.url);
	await wait("location.pathname === '/login' && document.getElementById('form') && document.readyState === 'complete' && visualViewport.scale === 1 && innerWidth === 390", "登录页");
	await check("登录页", "button:not([hidden]), input");
	await js("(document.querySelector('[name=name]').value = '手机玩家', document.querySelector('[name=password]').value = 'phone-pass')");
	await tap("document.getElementById('submit')");
	await wait("document.getElementById('noname-rotate')", "提示横屏");
	await wait("document.querySelectorAll('#noname-home .ng-mode').length >= 11", "主界面");
	await js("document.querySelector('#noname-home [data-mode=connect]').click()");
	await page.until("game.onlinehall && ui.rooms", "进大厅", 40_000);
	result.竖屏时提示横过来 = true;
	await check("横屏提示", "#noname-rotate button:not([hidden])");
	await shot("竖屏提示");
	await turn(true);
	result.横过来后提示消失 = !(await js("!!document.getElementById('noname-rotate')"));
	await sleep(800);
	result.大厅 = (await check("大厅", "#window > .menubutton.large, #noname-settings-button, #noname-home-button, #noname-help-button")).join(" ");
	await shot("大厅");

	// 联机信息、约战两个弹窗
	await tap("[...document.querySelectorAll('.menubutton.large')].find(n => n.textContent === '在线')");
	await shot("在线玩家");
	await tap("document.querySelector('.popup-container:not(.hidden)') ?? document.querySelector('.background')");
	await sleep(400);
	await tap("[...document.querySelectorAll('.menubutton.large')].find(n => n.textContent === '创建房间' && !n.closest('.ng-full'))");
	await page.until("ui.connectMenuContainer && !ui.connectMenuContainer.classList.contains('hidden')", "开房界面");
	await sleep(400);
	await check("开房", ".menu-container:not(.hidden) :is(.menu-tab > div, .menubutton.round, .ng-settings-close)");
	await shot("开房");
	await tap("document.querySelector('.menu-container.centermenu .menubutton.round')");
	await page.until("_status.waitingForPlayer && game.roomId", "房间建好");
	await sleep(1500);
	result.房间 = (await check("房间", "#window > .menubutton.large, #control > .control, #arena .menubutton.large, #noname-settings-button")).join(" ");
	await shot("房间");
	result.不露出联机地址 = !(await js("[...document.querySelectorAll('#window *')].some(n => !n.children.length && /wss?:\\/\\//.test(n.textContent) && n.checkVisibility({ opacityProperty: true }))"));

	await check("工具条", "#system2 > div");

	// 再竖过来，选“就这样玩”以后不再打扰
	await turn(false);
	await wait("document.getElementById('noname-rotate')", "再次提示");
	await tap(`document.querySelector('#noname-rotate [data-act="stay"]')`);
	result.可以坚持竖屏 = !(await js("!!document.getElementById('noname-rotate')"));
	result.页面报错 = page.errors.filter(e => !/Spine/.test(e)).length;
	page.errors.slice(0, 3).forEach(e => console.log("报错", e.slice(0, 250)));
	result.问题 = problems.length ? [...new Set(problems)].join("；") : 0;
	bad = Object.values(result).includes(false) || result.页面报错 || problems.length ? 1 : 0;
} catch (error) {
	console.log(error.message);
	if (out) await page.screenshot(path.join(out, "出错时.png")).catch(() => {});
}
console.log(bad ? "✖" : "✔", JSON.stringify(result), problems.length && bad ? problems.join("；") : "");
await page.close();
site.close();
await gateway.stop();
process.exit(bad);
