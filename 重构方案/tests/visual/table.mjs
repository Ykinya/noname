// 牌桌操作：拖出手牌区使用、手牌区内换位置、装备技能在武将旁边也有按钮、技能详情放大、结算框居中。用真实的鼠标或手指。
// 用法：node table.mjs <皮肤> <desktop|wide|phone> [截图目录]
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const [style = "on", device = "desktop", out] = process.argv.slice(2);
const mobile = device === "phone", size = mobile ? { width: 844, height: 390, mobile } : device === "wide" ? { width: 1920, height: 1000 } : { width: 1280, height: 720 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR ?? "D:/claude/noname" });
const page = await launch({ images: !!out, ...size });
page.onDialog = () => true;
if (mobile) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
const result = {}, shot = name => out && page.screenshot(path.join(out, `${style}-${device}-${name}.png`));
let bad = 1;
setTimeout(() => (console.log("总时限已到", JSON.stringify(result)), process.exit(1)), 100_000).unref();

const center = async js => JSON.parse(await page.run(`const n = ${js}; if (!n) return "null"; const r = n.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, left: r.x, top: r.y })`));
const pointer = (kind, at) =>
	mobile
		? page.send("Input.dispatchTouchEvent", { type: { down: "touchStart", move: "touchMove", up: "touchEnd" }[kind], touchPoints: kind === "up" ? [] : [at] })
		: page.send("Input.dispatchMouseEvent", { type: { down: "mousePressed", move: "mouseMoved", up: "mouseReleased" }[kind], x: at.x, y: at.y, button: "left", buttons: kind === "up" ? 0 : 1, clickCount: 1 });
const tap = async at => (await pointer("down", at), await pointer("up", at));
const drag = async (from, to, { hold, release = true } = {}) => {
	await pointer("down", from);
	for (let i = 1; i <= 12; i++) await pointer("move", { x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 }), await sleep(16);
	if (hold) await sleep(150), await shot(hold);
	if (release) await pointer("up", to);
	await sleep(120);
};
/** 等轮到自己空闲，再发指定的牌 */
const myTurn = async cards => {
	await page.until("_status.event.name === 'chooseToUse' && _status.event.type === 'phase' && _status.event.player === game.me && _status.imchoosing", "轮到自己", 20_000);
	await page.run(`
		const me = game.me;
		for (const c of me.getCards("h")) c.remove();
		for (const p of game.players) { p.hp = p.maxHp = 8; p.update(); }
		const make = ([suit, number, name]) => game.createCard(name, suit, number);
		me.directgain(${JSON.stringify(cards)}.map(make));
		me.getStat().card = {}; me.getStat().skill = {};
		delete _status.event._skillChoice;
		delete _status.event._cardChoice; delete _status.event._targetChoice;
		game.uncheck(); game.check();
		window.decadeUI.layout.updateHand();`);
	await sleep(600);
};
const hand = name => `game.me.getCards("h").find(c => c.name === "${name}")`;
const count = name => page.run(`return game.me.getCards("h").filter(c => c.name === "${name}").length`);

try {
	await prepare(page, site.url, { mode: "identity", config: { extension_十周年UI_newDecadeStyle: style, ...(mobile && { phonelayout: true, touchscreen: true }) }, modeConfig: { identity: { player_number: "4" } } });
	await page.goto(`${site.url}/?play=1`);
	await page.until("_status.imchoosing", "选将", 30_000);
	await page.run(`
		lib.config.game_speed = "vvfast";
		lib.skill._stop_auto = { trigger: { player: ["phaseZhunbeiBegin", "phaseUseBegin"] }, filter(event, player, name) { if (name === "phaseZhunbeiBegin") player.clearSkills(true); else if (player === game.me) { if (_status.auto) ui.click.auto(); window.__mine = true; } return false; }, content() {} };
		lib.translate._stop_auto = "停";
		game.addGlobalSkill("_stop_auto");
		if (!_status.auto) ui.click.auto();
	`);
	await page.until("window.__mine", "轮到出牌", 30_000);
	page.errors.length = 0;
	const middle = { x: size.width / 2, y: size.height * 0.45 }, factor = await page.run(`return innerWidth / ${size.width}`);
	middle.x *= factor;
	middle.y *= factor;

	// 不用选目标的牌：拖出去松手就用
	await myTurn([["heart", 7, "wuzhong"], ["spade", 5, "sha"], ["heart", 2, "shan"], ["club", 3, "sha"]]);
	await drag(await center(hand("wuzhong")), middle, { hold: "拖出" });
	await page.until("!game.me.getCards('h').some(c => c.name === 'wuzhong')", "无中生有用掉", 8000).then(() => (result.拖出就能用 = true), () => (result.拖出就能用 = false));

	// 拖到武将身上：对他使用
	await myTurn([["spade", 5, "sha"], ["heart", 2, "shan"], ["club", 3, "sha"]]);
	await page.run("window.__hit = null; lib.skill._note = { trigger: { player: 'useCard' }, filter(event, player) { if (player === game.me && event.card.name === 'sha') window.__hit = event.targets.map(t => t.playerid).join(); return false; }, content() {} }; lib.translate._note = '记'; game.addGlobalSkill('_note');");
	await page.run("window.__far = game.players.filter(p => p !== game.me).find(p => lib.filter.targetInRange({ name: 'sha' }, game.me, p) !== false && game.me.inRange(p)); _status.event._targetChoice = undefined;");
	const target = await center("window.__far.node?.avatar ?? window.__far"), from = await center(hand("sha"));
	await drag(from, target, { release: false });
	await sleep(150);
	result.指着目标有提示 = /^对 .+ 使用$/.test(await page.run("return document.querySelector('.dui-drag-tip')?.textContent ?? ''"));
	await shot("指着目标");
	await pointer("up", target);
	await page.until("window.__hit !== null", "杀用掉", 8000).catch(() => {});
	result.拖到谁就对谁用 = await page.run("return window.__hit === window.__far.playerid");

	// 需要选目标、没指着人：牌留在选中状态，等点目标
	await myTurn([["spade", 5, "guohe"], ["heart", 2, "shan"]]);
	await page.run("for (const p of game.players) if (p !== game.me && !p.countCards('h')) p.directgain([game.createCard('sha')]); game.uncheck(); game.check();");
	await drag(await center(hand("guohe")), middle);
	result.没指着人就留着选目标 = await page.run("return ui.selected.cards.length === 1 && ui.selected.cards[0].name === 'guohe' && game.players.some(p => p.classList.contains('selectable'))");
	await page.run("game.uncheck(); game.check();");

	// 拖出去又拖回来：不用
	await myTurn([["heart", 7, "wuzhong"], ["heart", 2, "shan"]]);
	const start = await center(hand("wuzhong"));
	await drag(start, middle, { release: false });
	await drag(middle, { x: start.x, y: start.y + 5 * factor }).catch(() => {});
	await sleep(500);
	result.拖回来就不用 = (await count("wuzhong")) === 1 && (await page.run("return !ui.selected.cards.length && !document.querySelector('.dui-dragging, .dui-drag-tip')"));

	// 现在不能用的牌：回到手里
	await drag(await center(hand("shan")), middle, { hold: "不能用" });
	await sleep(400);
	result.不能用的会回来 = (await count("shan")) === 1 && (await page.run("return !ui.selected.cards.length"));

	// 手牌区里左右拖：换位置，不使用
	await myTurn([["spade", 5, "sha"], ["heart", 2, "shan"], ["club", 3, "wuzhong"]]);
	const order = () => page.run("return [...ui.handcards1.childNodes].filter(c => !c.classList.contains('removing')).map(c => c.name).join()");
	const before = await order(), names = before.split(",");
	const a = await center(hand(names[0])), b = await center(hand(names[2]));
	await drag(a, { x: b.x + 10 * factor, y: a.y });
	await sleep(400);
	result.左右拖换位置 = (await order()) === [names[1], names[2], names[0]].join();
	result.换位置后不会选中 = await page.run("return !ui.selected.cards.length");

	// 点一下仍然是选中
	await tap(await center(hand("wuzhong")));
	await sleep(300);
	result.点按还能选中 = await page.run("return ui.selected.cards[0]?.name === 'wuzhong'");
	await page.run("game.uncheck(); game.check();");

	// 手牌多到要横向滚动：照样能往上拖出去，用完滚动条还在
	await page.run("lib.config.fold_card = true; lib.config.extension_十周年UI_handFoldMin = 60;");
	await myTurn([["heart", 7, "wuzhong"], ...Array.from({ length: 23 }, (_, i) => ["club", (i % 13) + 1, "shan"])]);
	const scrolls = () => page.run("return ui.handcards1Container.classList.contains('scrollh')");
	result.手牌多时能滚动 = await scrolls();
	// 叠在一起时只露出左边一条，从那里往上拖（横着划是滚动）
	const last = await center(hand("wuzhong")), grip = { x: last.left + last.w * 0.15, y: last.y };
	await drag(grip, { x: grip.x + 20 * factor, y: middle.y }, { hold: "很多牌" });
	await page.until("!game.me.getCards('h').some(c => c.name === 'wuzhong')", "无中生有用掉", 8000).then(() => (result.手牌多也能拖出 = true), () => (result.手牌多也能拖出 = false));
	await sleep(600);
	result.滚动还原了 = (await scrolls()) && (await page.run("return !ui.handcards1Container.classList.contains('dui-drag-open') && !ui.handcards1.style.marginLeft"));
	await page.run("lib.config.extension_十周年UI_handFoldMin = 9;");

	// 丈八蛇矛：武将旁边有按钮，点了发动
	await myTurn([["spade", 12, "zhangba"], ["heart", 2, "shan"], ["club", 3, "shan"]]);
	await drag(await center(hand("zhangba")), middle);
	await page.until("game.me.getCards('e').some(c => c.name === 'zhangba') && _status.event.type === 'phase' && _status.event.name === 'chooseToUse'", "装上丈八蛇矛", 8000);
	await sleep(1200);
	const button = `[...document.querySelectorAll(":is(.skill-control, .skill-controlzuoshou, .gskill-control) [data-id='zhangba_skill']")].find(n => n.checkVisibility())`;
	result.装备按钮 = await page.run(`return ${button}?.textContent ?? "没有"`);
	await shot("装备按钮");
	const at = await center(button);
	if (at) {
		result.装备按钮在武将旁边 = await page.run(`const r = ${button}.getBoundingClientRect(), m = game.me.getBoundingClientRect(); const gap = Math.max(r.left - m.right, m.left - r.right); return gap > -8 && gap < 260 * ${factor} && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === ${button};`);
		await tap(at);
		await sleep(500);
		result.点了能发动 = (await page.run("return _status.event.skill")) === "zhangba_skill";
		await shot("装备已发动");
		// 两张牌一张张拖出来，第二张拖到人身上
		await drag(await center(`game.me.getCards("h").find(c => c.classList.contains("selectable") && !c.classList.contains("selected"))`), middle);
		result.先选上一张 = await page.run("return ui.selected.cards.length === 1 && _status.event.skill === 'zhangba_skill'");
		await page.run("window.__hit = null");
		await page.run("ui.click.skill && (_status.event.skill ? ui.click.cancel() : 0); game.uncheck(); game.check();");
	} else result.点了能发动 = false;
	// 换一把没有主动技的武器
	await myTurn([["club", 1, "zhuge"], ["heart", 2, "shan"], ["club", 3, "shan"]]);
	await drag(await center(hand("zhuge")), middle);
	await page.until("game.me.getCards('e').some(c => c.name === 'zhuge') && _status.event.type === 'phase' && _status.event.name === 'chooseToUse'", "换成诸葛连弩", 8000);
	await sleep(600);
	result.换了武器按钮就没了 = await page.run(`return !${button}`);

	// 技能详情：放大、居中、不出屏幕
	await page.run("game.me.addSkill(['rende', 'jizhi', 'qixi', 'fanjian', 'guanxing', 'zhiheng']);");
	const click = await page.run("return !!window.app.pluginsMap.character?.click?.playerIntro");
	if (click) {
		await page.run("const p = window.app.pluginsMap.character; p.click.playerIntro.call(p, new MouseEvent('click'), game.players.find(x => x !== game.me));");
		await sleep(700);
		const box = JSON.parse(await page.run(`
			const d = document.querySelector('.popup-container > [class*="-character-dialog"]'); let l = 1e9, t = 1e9, r = 0, b = 0;
			const s = getComputedStyle(d, "::before"), z = Number(d.style.zoom) || 1, own = d.getBoundingClientRect(), k = own.width / d.offsetWidth;
			for (const n of [d, ...d.querySelectorAll(":scope > :is(.skin1, .blackBg)")]) { const q = n.getBoundingClientRect(); if (!q.width) continue; l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom); }
			const text = [...d.querySelectorAll(".xskill > div:last-child")].find(n => n.checkVisibility()), font = text ? parseFloat(getComputedStyle(text).fontSize) * (parseFloat(getComputedStyle(text).fontSize) > 17 ? 1 : 1) : 0;
			return JSON.stringify({ zoom: z, l: l / innerWidth, t: t / innerHeight, r: 1 - r / innerWidth, b: 1 - b / innerHeight, font, k });`));
		result.详情 = `${box.zoom.toFixed(2)} 倍 左${box.l.toFixed(2)} 上${box.t.toFixed(2)} 右${box.r.toFixed(2)} 下${box.b.toFixed(2)} 字${box.font.toFixed(0)}`;
		result.详情在屏幕内 = Math.min(box.l, box.t, box.r, box.b) > -0.02;
		result.详情居中 = Math.abs(box.l - box.r) < 0.14 && Math.abs(box.t - box.b) < 0.16;
		await shot("技能详情");
		await page.run("document.querySelectorAll('.popup-container').forEach(n => n.classList.contains('hidden') || (n.delete ?? n.remove).call(n)); game.resume2();");
	}

	// 结算框
	await page.run("game.players.at(-1).nickname; for (const p of game.players.filter(p => p !== game.me).slice(0, 2)) { game.players.remove(p); game.dead.push(p); } setTimeout(() => game.over(true), 0);");
	await page.until("_status.over && document.querySelector('#arena > .dialog table')", "结算", 8000);
	await sleep(900);
	const over = JSON.parse(await page.run(`
		const d = [...document.querySelectorAll('#arena > .dialog')].find(n => n.querySelector('table')), r = d.getBoundingClientRect(), boxes = [...document.querySelectorAll('#dui-controls > .control > div, #control > .control > div')].filter(n => n.checkVisibility() && n.getBoundingClientRect().width > 4).map(n => n.getBoundingClientRect());
		const area = d.querySelector('.content-container');
		return JSON.stringify({ x: (r.left + r.right) / 2 / innerWidth, y: (r.top + r.bottom) / 2 / innerHeight, w: r.width / innerWidth, h: r.height / innerHeight, top: r.top, hidden: area.scrollHeight - area.clientHeight, cover: boxes.filter(b => Math.min(b.right, r.right) - Math.max(b.left, r.left) > 4 && Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top) > 4).length, buttons: boxes.length });`));
	result.结算框 = `中心 ${over.x.toFixed(2)},${over.y.toFixed(2)} 占 ${over.w.toFixed(2)}×${over.h.toFixed(2)}`;
	result.结算框居中 = Math.abs(over.x - 0.5) < 0.03 && Math.abs(over.y - 0.5) < 0.06;
	result.结算框完整 = over.hidden < 3 && over.top >= 0;
	result.按钮没被挡 = !over.cover && over.buttons > 0;
	await shot("结算");
	const errors = page.errors.filter(e => !/[sS]pine|特效未加载/.test(e));
	result.页面报错 = errors.length;
	errors.slice(0, 4).forEach(e => console.log("报错", e.slice(0, 400)));
	bad = Object.values(result).includes(false) || errors.length ? 1 : 0;
} catch (error) {
	console.log(error.message.slice(0, 700));
	await shot("出错");
}
console.log(bad ? "✖" : "✔", style, device, JSON.stringify(result));
await page.close();
site.close();
process.exit(bad);
