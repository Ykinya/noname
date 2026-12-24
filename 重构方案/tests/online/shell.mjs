// 主界面按钮、联机地址、问题反馈、补上的武将图、单机手气卡。用法：node shell.mjs [desktop|phone] [截图目录]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAccounts } from "../../online/accounts.ts";
import { createGateway } from "../../online/gateway.ts";
import { launch } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const [device = "desktop", out] = process.argv.slice(2), mobile = device === "phone";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a);
const accounts = createAccounts(":memory:"), feedbackDir = fs.mkdtempSync(path.join(os.tmpdir(), "noname-feedback-"));
await accounts.createUser("admin", "admin-pass", "admin");
const gateway = createGateway({ port: 0 });
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR, gatewayPort: await gateway.start(), accounts, feedbackDir });
const page = await launch({ images: true, ...(mobile ? { width: 844, height: 390, mobile } : { width: 1280, height: 720 }) });
page.onDialog = text => !/邀请链接|是否切换到触屏/.test(text);
if (mobile) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
const js = async expression => {
	const { result, exceptionDetails } = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
	if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
	return result.value;
};
const wait = async (expression, what, ms = 30_000) => {
	for (const end = Date.now() + ms; !(await js(`!!(${expression})`).catch(() => false)); await sleep(100)) if (Date.now() > end) throw new Error(`等待超时：${what}\n${await js("location.href + ' ' + document.body.innerText.slice(0, 300)")}\n${page.errors.slice(-3).join("\n")}`);
};
/** 真实的点按：被挡住就点不到，和玩家一样 */
const tap = async (selector, what = selector) => {
	await wait(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`, what);
	const [x, y, reach, over] = JSON.parse(await js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}), r = n.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, t = document.elementFromPoint(x, y); return JSON.stringify([x, y, n.contains(t), t?.className + "#" + t?.id]); })()`));
	if (!reach) throw new Error(`${what} 被 ${over} 盖住`);
	if (mobile) for (const type of ["touchStart", "touchEnd"]) await page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchStart" ? [{ x, y }] : [] });
	else for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
	await sleep(400);
};
const shot = async name => out && (await sleep(400), await page.screenshot(path.join(out, `${device}-${name}.png`)));
const HOME = "document.querySelectorAll('#noname-home .ng-mode').length >= 11", result = {};
let bad = 1;
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 115_000).unref();
try {
	await page.send("Network.enable");
	await page.send("Network.setCookie", { name: "noname_session", value: (await accounts.login("admin", "admin-pass")).token, url: site.url });
	await page.goto(site.url + "/");
	await wait(HOME, "主界面");
	result.第一次进入先到主界面 = true;
	await sleep(1200);
	await shot("主界面");

	// ── 联机地址 ──
	await tap(".ng-address-button", "联机地址");
	result.地址默认本站大厅 = await js("document.querySelector('.ng-address input').value === '' && document.querySelector('.ng-address input').placeholder === '本站大厅'");
	await shot("联机地址");
	await tap(".ng-address .primary", "连接");
	await page.until("game.onlinehall && ui.rooms", "大厅", 40_000);
	log("大厅");
	await sleep(1500);
	result.大厅右上角没有好友和选择模式 = await js("[...document.querySelectorAll('#system > div > div')].filter(n => n.checkVisibility({ opacityProperty: true })).every(n => !/好友|选择模式|退出房间/.test(n.textContent))");
	result.大厅右下角有好友 = await js("[...document.querySelectorAll('#noname-hall .ng-dock button')].some(n => /好友/.test(n.textContent) && n.checkVisibility())");
	await shot("大厅");
	await tap("#noname-home-button", "大厅里的主界面");
	await wait(HOME, "从大厅回到主界面");
	result.大厅能回主界面 = true;
	result.记住最近的地址 = await js("(document.querySelector('.ng-address-button').click(), [...document.querySelectorAll('.ng-history button')].map(n => n.textContent).join())") === "本站大厅";
	await js("document.querySelector('.ng-address [type=button].ng-btn').click()");

	// ── 房间 ──
	await tap("#noname-home [data-mode=connect]", "联机大厅");
	await page.until("game.onlinehall && ui.rooms", "大厅", 40_000);
	await page.run(`setTimeout(() => { lib.configOL.mode = "identity"; game.send("server", "create", game.onlineKey, get.connectNickname(), lib.config.connect_avatar); }, 0)`);
	await page.until("_status.waitingForPlayer && game.roomId", "房间建好");
	await sleep(1500);
	result.房间里能邀请好友 = await js("document.querySelector('#friendsbutton').checkVisibility()");
	await shot("房间");
	// 房间里改选将数量，应用后马上写进房间配置
	const setting = '#window .menu-container:not(.hidden) .config:has([aria-label="选将数量"])';
	await page.run(`setTimeout(() => [...document.querySelectorAll('#window div')].find(n => n.textContent === '房间设置' && n.checkVisibility()).dispatchEvent(new ${mobile ? 'Event("touchend")' : 'MouseEvent("click")'}), 0)`);
	await sleep(900);
	await shot("房间设置");
	result.房间设置里有选将数量 = await js(`[...document.querySelectorAll('.menu-container:not(.hidden) [aria-label$="选将数量"]')].filter(n => n.checkVisibility()).map(n => n.getAttribute("aria-label") + n.value).join()`) === "选将数量30,主公选将数量35";
	await tap(setting + " [title=增加]", "加");
	await js(`(() => { const n = document.querySelector('${setting} input'); n.value = 77; n.dispatchEvent(new Event("change")); })()`);
	result.超过50按50 = await js(`document.querySelector('${setting} input').value`) === "50";
	await tap("#window .menu-container:not(.hidden) .menubutton.round", "应用设置");
	await sleep(500);
	result.改了马上生效 = await page.run("return lib.configOL.choice_count") === 50;
	await tap("#noname-home-button", "房间里的主界面");
	await wait(HOME, "从房间回到主界面");
	result.房间能回主界面 = true;
	log("房间");

	// ── 单机：补上的图、手气卡、对局中回主界面 ──
	await tap("#noname-home [data-mode=identity]", "身份场");
	await page.until("game.players?.length > 1 && ui.dialog", "选将", 40_000);
	const portrait = await page.run("const n = ui.create.button('pot_xiahouba', 'character', document.createElement('div')); return n.style.backgroundImage + get.translation('pot_xiahouba');");
	result.缺图武将有图 = /^url\("image\/character\/xiahouba\.jpg"\)/.test(portrait);
	await tap("#noname-settings-button", "设置");
	result.设置页上也有主界面 = await js("(() => { const b = document.querySelector('#noname-home-button'), r = b.getBoundingClientRect(), t = document.querySelector('#window .ng-full:not(.hidden) .ng-settings-title'), range = document.createRange(); range.selectNodeContents(t); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) && range.getBoundingClientRect().x >= r.right; })()");
	await shot("设置");
	await js("document.querySelector('.ng-full:not(.hidden) .ng-settings-close').click()");
	await sleep(500);
	const lucky = [];
	for (const end = Date.now() + 30_000; Date.now() < end && (await page.run("return !(game.phaseNumber > 0)")); await sleep(200)) {
		const text = await page.run("return (ui.cardDialog?.textContent ?? '') + (ui.dialog?.textContent ?? '')"), left = text.match(/还可以换(\d)次/)?.[1];
		if (left && left !== lucky.at(-1)) {
			if (!lucky.length) await shot("单机手气卡");
			lucky.push(left);
		}
		await page.run(`const d = ui.dialog; if (!${!!left} && _status.event?.isMine?.()) { const b = d?.querySelector('.button.character.selectable:not(.selected)'); _status.clicked = false; if (b && !ui.selected.buttons.length) b.dispatchEvent(new Event(lib.config.touchscreen ? 'touchend' : 'click')); } _status.clicked = false; [...(ui.confirm?.childNodes ?? [])].find(n => n.link === 'ok')?.dispatchEvent(new Event(lib.config.touchscreen ? 'touchend' : 'click'));`).catch(() => {});
	}
	result.单机手气卡 = lucky.join("");
	await shot("单机开局");
	await sleep(1500);
	log("单机开局");

	// ── 问题反馈 ──
	await tap((await js("!!document.querySelector(\"img[src$='wenhao.png']\")")) ? "img[src$='wenhao.png']" : "#noname-help-button", "问号");
	await wait("document.querySelector('#noname-feedback')?.open", "反馈窗口");
	await js(`(async () => {
		const box = document.querySelector('#noname-feedback'), text = box.querySelector('textarea');
		text.value = '选将时【遗计】没有反应\\n第二行'; text.dispatchEvent(new Event('input'));
		const make = (w, h, color, type, name) => new Promise(done => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, w, h); c.toBlob(b => done(new File([b], name, { type })), type); });
		const data = new DataTransfer();
		data.items.add(await make(1600, 900, '#7a2', 'image/png', 'a.png')); data.items.add(await make(800, 1200, '#27a', 'image/jpeg', 'b.jpg'));
		box.dispatchEvent(Object.assign(new Event('drop', { cancelable: true }), { dataTransfer: data }));
	})()`);
	await wait("document.querySelectorAll('.ng-shots img').length === 2", "两张预览");
	result.反馈窗口不出屏幕 = await js("(() => { const r = document.querySelector('#noname-feedback').getBoundingClientRect(); return r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()");
	await shot("反馈");
	await js("document.querySelector('#noname-feedback .primary').scrollIntoView()");
	await tap("#noname-feedback .primary", "提交");
	await wait("!document.querySelector('#noname-feedback')", "提交后关闭", 15_000);
	const [saved] = accounts.feedback();
	result.反馈存好了 = saved.text === "选将时【遗计】没有反应\n第二行" && saved.images.map(i => i.type).join() === "image/png,image/jpeg" && saved.images.every(i => fs.statSync(path.join(feedbackDir, String(saved.id), String(i.n))).size === i.size) && /单机/.test(saved.context.界面) && !!saved.context.浏览器;

	// ── 对局中回主界面：先问一句 ──
	await tap("#noname-home-button", "对局中的主界面");
	await wait("document.querySelector('#noname-ask')?.open", "先问一句");
	await shot("离开前先问");
	await tap("#noname-ask .primary", "确定回去");
	await wait(HOME, "从对局回到主界面");
	result.对局中能回主界面 = true;
	log("反馈");

	// ── 后台 ──
	const errors = page.errors.splice(0);
	await page.goto(site.url + "/admin");
	await wait("document.getElementById('gate')", "后台");
	await js("(document.querySelector('#gate [name=password]').value = 'admin-pass', document.querySelector('#gate button').click())");
	await wait("document.querySelector('#feedback pre')", "后台看到反馈");
	await js("[...document.querySelectorAll('#feedback button')].find(n => /看图/.test(n.textContent)).click()");
	await wait("[...document.querySelectorAll('#feedback img')].filter(n => n.naturalWidth).length === 2", "后台看到图片");
	await js("(document.querySelector('#feedback details').open = true, document.querySelector('#feedback').scrollIntoView())");
	await shot("后台反馈");
	await js("[...document.querySelectorAll('#feedback button')].find(n => n.textContent === '标为已处理').click()");
	await wait("document.querySelector('#feedback li.done')", "标为已处理");
	await js("[...document.querySelectorAll('#feedback button')].find(n => n.textContent === '删除').click()");
	await js("document.querySelector('#ask-yes').click()");
	await wait("/还没有反馈/.test(document.querySelector('#feedback').textContent)", "删除");
	result.后台能看能删 = !fs.existsSync(path.join(feedbackDir, String(saved.id)));
	for (const e of new Set(errors)) log("报错", e.slice(0, 500));
	result.页面报错 = errors.length;
	bad = Object.values(result).some(v => v === false) || errors.length || result.单机手气卡 !== "7654321";
} catch (error) {
	log(error.message.slice(0, 900));
	await shot("出错").catch(() => {});
}
log(bad ? "✖" : "✔", device, JSON.stringify(result));
await page.close();
site.close();
await gateway.stop();
fs.rmSync(feedbackDir, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
