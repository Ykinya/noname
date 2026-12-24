// 大厅、好友、邀请、聊天：两个真实浏览器。用法：node social.mjs [desktop|wide|phone] [截图目录]
import path from "node:path";
import { createAccounts } from "../../online/accounts.ts";
import { createGateway } from "../../online/gateway.ts";
import { launch } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const [device = "desktop", out] = process.argv.slice(2), mobile = device === "phone";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a);
const accounts = createAccounts(":memory:");
accounts.saveSettings({ autoLobby: false });
const users = [];
for (const name of ["liubei", "guanyu"]) users.push(await accounts.createUser(name, "peach-pass"));
accounts.saveProfile(users[0].id, { connect_nickname: "刘备", connect_avatar: "re_liubei", show_splash: "always" });
accounts.saveProfile(users[1].id, { connect_nickname: "关羽", connect_avatar: "re_guanyu", show_splash: "always" });
const gateway = createGateway({ port: 0 });
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR, gatewayPort: await gateway.start(), accounts });
const open = async name => {
	const page = await launch({ images: !!out, ...(mobile ? { width: 844, height: 390, mobile } : device === "wide" ? { width: 2000, height: 1080 } : { width: 1280, height: 720 }) });
	page.onDialog = text => !/邀请链接|是否切换到触屏/.test(text);
	if (mobile) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
	page.js = async expression => (await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
	page.wait = async (expression, what, ms = 30_000) => {
		for (const end = Date.now() + ms; !(await page.js(`!!(${expression})`).catch(() => false)); await sleep(100)) if (Date.now() > end) throw new Error(`${name} 等待超时：${what}\n${await page.js("location.href + document.body.innerText.slice(0, 300)")}\n${page.errors.slice(-3).join("\n")}`);
	};
	page.shot = async label => out && (await sleep(500), await page.screenshot(path.join(out, `${device}-${label}.png`)));
	await page.send("Network.enable");
	await page.send("Network.setCookie", { name: "noname_session", value: (await accounts.login(name, "peach-pass")).token, url: site.url });
	await page.goto(site.url + "/");
	return page;
};
/** 看得见的按钮都点得到、不出屏幕、不互相压住 */
const problems = [];
const check = async (page, stage, selector) => {
	const list = JSON.parse(await page.js(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(selector)})].filter(n => n.checkVisibility({ opacityProperty: true, visibilityProperty: true })).map(n => { const r = n.getBoundingClientRect(), t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { text: (n.textContent.trim() || n.id || n.className).slice(0, 8), x: r.x, y: r.y, r: r.right, b: r.bottom, w: innerWidth, h: innerHeight, reach: n.contains(t), over: t?.className }; }))`));
	for (const [i, a] of list.entries()) {
		if (!a.reach) problems.push(`${stage}：${a.text} 被 ${a.over} 盖住`);
		if (a.x < -1 || a.r > a.w + 1 || a.y < -1 || a.b > a.h + 1) problems.push(`${stage}：${a.text} 超出屏幕`);
		for (const b of list.slice(i + 1)) if (Math.min(a.r, b.r) - Math.max(a.x, b.x) > 3 && Math.min(a.b, b.b) - Math.max(a.y, b.y) > 3) problems.push(`${stage}：${a.text} 压住 ${b.text}`);
	}
	return list.length;
};
const result = {};
let bad = 1;
const pages = [];
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 115_000).unref();
try {
	pages.push(...(await Promise.all([open("liubei"), open("guanyu")])));
	const [a, b] = pages;
	// ── 模式选择页 ──
	for (const page of pages) await page.wait("document.querySelectorAll('#noname-home .ng-mode').length >= 11", "模式选择页");
	await sleep(1500);
	result.左上角昵称 = await a.js("document.querySelector('.ng-nickname b').textContent");
	result.左上角头像 = await a.js("/re_liubei/.test(document.querySelector('.ng-portrait img').src)");
	result.首页按钮数 = await check(a, "首页", "#noname-home button.big, #noname-home .ng-dock button, #noname-home .ng-profile button");
	await a.shot("首页");
	await a.js("[...document.querySelectorAll('.ng-dock button')].find(n => /武将/.test(n.textContent)).click()");
	await a.wait("document.querySelectorAll('#noname-gallery .ng-card').length >= 40", "武将图鉴");
	result.还没进模式就能看武将 = await a.js("parseInt(document.querySelector('.ng-count').textContent) > 2000 && document.querySelectorAll('#noname-gallery .ng-summary b').length > 40");
	await sleep(800);
	await a.shot("武将图鉴");
	await a.js("document.querySelector('#noname-gallery .ng-card').click()");
	await a.shot("武将详情");
	await a.js("(document.querySelector('.ng-detail .primary').click(), [...document.querySelectorAll('#noname-gallery header .ng-btn')].at(-1).click())");
	log("首页");

	// ── 加好友：两边都在首页 ──
	const friendButton = "[...document.querySelectorAll('.ng-dock button')].find(n => /好友/.test(n.textContent)).click()";
	for (const page of pages) await page.js(friendButton);
	await a.js("(document.querySelector('#noname-friends input').value = 'guanyu', document.querySelector('#noname-friends form').requestSubmit())");
	await b.wait("/刘备/.test(document.querySelector('.ng-friend-list').textContent)", "收到好友申请");
	result.有申请时显示数字 = await b.js("document.querySelector('.ng-dock .ng-chat-unread').textContent === '1'");
	await b.shot("好友申请");
	await b.js("[...document.querySelectorAll('.ng-friend button')].find(n => n.textContent === '同意').click()");
	await a.wait("/在线 1/.test(document.querySelector('.ng-friend-list').textContent)", "成为好友并看到在线");
	await a.js("document.querySelector('#noname-friends header button').click()");
	log("好友");

	// ── 一人进大厅开房，邀请还在首页的另一人 ──
	await a.js("document.querySelector('.ng-mode[data-mode=connect]').click()");
	await a.until("lib.config.mode === 'connect' && ui.ipbutton || game.onlinehall", "联机页面", 30_000);
	await a.run("if (!game.onlinehall) setTimeout(() => ui.ipbutton.dispatchEvent(new MouseEvent('click')), 0)");
	await a.until("game.onlinehall && ui.rooms && document.querySelector('#noname-hall')", "大厅", 30_000);
	await sleep(700);
	await check(a, "大厅", "#noname-hall button, #window > .menubutton.large.connectevents, #noname-settings-button, #system2 > div");
	await a.shot("大厅-空");
	await a.run("lib.configOL.mode = 'identity'; setTimeout(() => game.send('server', 'create', game.onlineKey, get.connectNickname(), lib.config.connect_avatar), 0)");
	await a.until("_status.waitingForPlayer && game.roomId", "房间建好");
	result.进房间后大厅收起 = await a.js("getComputedStyle(document.querySelector('#noname-hall')).display === 'none'");
	const room = await a.run("return game.roomId");
	await a.wait("/邀请好友/.test(document.querySelector('#friendsbutton')?.textContent)", "邀请按钮");
	await a.js("document.querySelector('#friendsbutton').click()");
	await a.wait("[...document.querySelectorAll('.ng-friend button')].some(n => n.textContent === '邀请')", "好友旁边的邀请");
	await a.shot("邀请");
	await a.js("[...document.querySelectorAll('.ng-friend button')].find(n => n.textContent === '邀请').click()");
	await b.wait("document.querySelector('#noname-invite')", "收到邀请");
	result.邀请显示是谁 = await b.js("/关羽|刘备/.test(document.querySelector('#noname-invite').textContent)");
	await b.shot("收到邀请");
	await b.js("[...document.querySelectorAll('#noname-invite button')].find(n => n.textContent === '进入').click()");
	await b.until(`_status.waitingForPlayer && game.roomId === "${room}"`, "进入好友的房间", 40_000);
	result.接受后进了那个房间 = true;
	await a.until("game.connectPlayers?.filter(p => p.nickname).length === 2", "房主看到对方", 10_000);
	await a.js("document.querySelector('#noname-friends header button').click()");
	log("邀请进房");

	// ── 聊天 ──
	await a.run("ui.chatButton.click()");
	await b.run("document.querySelector('#noname-chat form input').value = '桃园结义'; document.querySelector('#noname-chat form').requestSubmit();");
	await a.wait("/桃园结义/.test(document.querySelector('.ng-chat-list').textContent)", "收到聊天");
	result.聊天能收发 = true;
	await b.wait("document.querySelector('.ng-chat-button .ng-chat-unread').textContent !== ''", "未读数字", 5000).catch(() => {});
	result.没打开时显示未读 = (await b.js("document.querySelector('.ng-chat-button .ng-chat-unread').textContent")) !== "";
	await sleep(500);
	result.牌桌没被推走 = await a.js("(() => { let n = document.querySelector('#noname-chat'); while ((n = n.parentElement)) if (n.scrollLeft || n.scrollTop) return false; return Math.abs(ui_window.getBoundingClientRect().x) < 1; })()".replace("ui_window", "document.querySelector('#window')"));
	result.聊天内容没叠在一起 = await a.js("(() => { const r = [...document.querySelector('#noname-chat').children].map(n => n.getBoundingClientRect()); return r.every((x, i) => !i || x.top >= r[i - 1].bottom - 1); })()");
	result.房间里左上角也没有托管 = await a.js("getComputedStyle(document.querySelector('#autobutton')).display === 'none'");
	result.聊天在右侧且半透明 = await a.js("(() => { const p = document.querySelector('#noname-chat'), r = p.getBoundingClientRect(); return p.classList.contains('open') && Math.abs(r.right - innerWidth) < 2 && r.width < innerWidth * 0.5 && /0\\.\\d/.test(getComputedStyle(p).backgroundImage); })()");
	await a.js("[...document.querySelectorAll('.ng-chat-tabs button')].at(-1).click()");
	await sleep(900);
	await a.shot("聊天");
	await a.run("ui.chatButton.click()");
	await sleep(400);
	result.再点一次收起 = await a.js("getComputedStyle(document.querySelector('#noname-chat')).visibility === 'hidden'");

	// ── 开局：左上角没有托管，记录和整理手牌在手牌左上角 ──
	await a.run("setTimeout(() => ui.connectStartButton.dispatchEvent(new MouseEvent('click', { bubbles: true })), 0)");
	await b.until("_status.gameStarted", "开局");
	for (const page of pages) await page.run("_status.auto = true; if (_status.imchoosing) { ui.click.auto(); ui.click.auto(); _status.auto = true; }");
	await b.until("game.me?.countCards('h') > 0", "发牌", 40_000);
	await sleep(2500);
	result.左上角没有托管 = await b.js("getComputedStyle(document.querySelector('#autobutton')).display === 'none'");
	result.手牌旁的按钮 = await b.js("[...document.querySelectorAll('#noname-hand-tools.shown > div')].filter(n => n.checkVisibility()).map(n => n.textContent).join(' ')");
	const corner = JSON.parse(await b.js("(() => { const t = document.querySelector('#noname-hand-tools').getBoundingClientRect(); return JSON.stringify({ x: t.x / innerWidth, y: t.y / innerHeight, right: t.right / innerWidth }); })()"));
	result.在手牌左上方 = corner.x > 0.08 && corner.right < 0.5 && corner.y > 0.55;
	await check(b, "牌局", "#noname-hand-tools > div, #noname-settings-button");
	await b.shot("牌局");
	await b.js("[...document.querySelectorAll('#noname-hand-tools > div')].find(n => n.textContent === '记录').click()");
	await sleep(700);
	result.记录能打开 = await b.js("!!document.querySelector('.pausedbg, #sidebar') && document.querySelector('.pausedbg') !== null");
	await b.shot("记录");
	result.页面报错 = pages.flatMap(p => p.errors).filter(e => !/Spine|特效未加载|播放组件/.test(e)).length;
	pages.flatMap(p => p.errors).filter(e => !/Spine|特效未加载|播放组件/.test(e)).slice(0, 4).forEach(e => log("报错", e.slice(0, 1200)));
	result.问题 = problems.length ? [...new Set(problems)].join("；") : 0;
	bad = Object.values(result).includes(false) || result.页面报错 || problems.length || !/记录/.test(result.手牌旁的按钮) || !/整理手牌/.test(result.手牌旁的按钮) ? 1 : 0;
} catch (error) {
	console.log(error.message);
	if (out) for (const [i, page] of pages.entries()) await page.screenshot(path.join(out, `${device}-出错${i}.png`)).catch(() => {});
}
log(bad ? "✖" : "✔", device, JSON.stringify(result));
await Promise.all(pages.map(p => p.close().catch(() => {})));
site.close();
await gateway.stop();
process.exit(bad);
