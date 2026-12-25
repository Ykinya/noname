// 响应类询问（无懈可击、闪）：“自动选择”“自动确认”怎么开都不会卡住，也不会替玩家做主。用真实的鼠标或手指。
// 用法：node wuxie.mjs <自动选择 0|1><自动确认 0|1> [皮肤] [desktop|phone] [截图目录]   例如 node wuxie.mjs 11
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const [switches = "11", style = "on", device = "desktop", out] = process.argv.slice(2);
const [select, confirm] = [...switches].map(c => c === "1");
const mobile = device === "phone", size = mobile ? { width: 844, height: 390, mobile } : { width: 1280, height: 720 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR ?? "D:/claude/noname" });
const page = await launch({ images: !!out, ...size });
if (mobile) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
const name = `${switches}-${style}-${device}`, result = {}, shot = what => out && page.screenshot(path.join(out, `无懈-${name}-${what}.png`));
let bad = 1;
setTimeout(() => (console.log("总时限已到", name, JSON.stringify(result)), process.exit(1)), 110_000).unref();

const center = async js => JSON.parse(await page.run(`const n = ${js}; if (!n) return "null"; const r = n.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 })`));
const pointer = (kind, at) =>
	mobile
		? page.send("Input.dispatchTouchEvent", { type: { down: "touchStart", move: "touchMove", up: "touchEnd" }[kind], touchPoints: kind === "up" ? [] : [at] })
		: page.send("Input.dispatchMouseEvent", { type: { down: "mousePressed", move: "mouseMoved", up: "mouseReleased" }[kind], x: at.x, y: at.y, button: "left", buttons: kind === "up" ? 0 : 1, clickCount: 1 });
/** 牌和按钮会滑到位，等停稳了再点，不然会点空 */
const tap = async (js, what) => {
	let at = null;
	for (let last = "", i = 0; i < 40; i++, await sleep(60)) {
		at = await center(js);
		if (at && JSON.stringify(at) === last) break;
		last = JSON.stringify(at);
	}
	if (!at) throw new Error("找不到" + what);
	await pointer("down", at);
	await pointer("up", at);
	await sleep(250);
};
const button = link => `[...(ui.confirm?.childNodes ?? [])].find(n => n.link === "${link}" && n.checkVisibility())`;
const inHand = card => `game.me.getCards("h").find(c => c.name === "${card}")`;
const asking = "(_status.event.name === 'chooseToUse' || _status.event.name === 'chooseToRespond') && _status.event.type !== 'phase' && _status.event.player === game.me && _status.paused && !_status.event.__answered";

/** 等到问自己，检查能不能回答，然后照 how 回答。返回这次的提示语 */
const answer = async (how, card = "wuxie") => {
	await page.until(asking, "问自己要不要出牌", 12_000);
	await sleep(450);
	const state = await page.run(`const e = _status.event; return { text: String(e.prompt ?? e.dialog?.textContent ?? ""), done: !!e.result, cancel: !!${button("cancel")}, ok: !!${button("ok")}, picked: ui.selected.cards.length, usable: !!${inHand(card)}?.classList.contains("selectable") };`);
	if (state.done || !state.cancel || !state.usable) {
		await shot("卡住");
		throw new Error(`卡住了：${JSON.stringify(state)}`);
	}
	if (state.picked !== (select ? 1 : 0)) throw new Error(`选牌状态不对：${JSON.stringify(state)}`);
	await page.run("window.__event = _status.event");
	const over = "return !!window.__event.result || _status.event !== window.__event";
	if (how === "取消") await tap(button("cancel"), "取消");
	else if (how === "不无懈") await tap("ui.tempnowuxie?.firstChild", "不无懈按钮");
	else if (how === "拖出") {
		const from = await center(inHand(card)), to = { x: from.x + 10, y: from.y - size.height * 0.45 };
		await pointer("down", from);
		for (let i = 1; i <= 10; i++) await pointer("move", { x: from.x + i, y: from.y + ((to.y - from.y) * i) / 10 }), await sleep(16);
		await pointer("up", to);
		await sleep(250);
	} else {
		// 已经替我选好的：直接点确定。“重选”是先点掉再点上
		if (!state.picked || how === "重选") await tap(inHand(card), "手牌");
		if (how === "重选" && state.picked) {
			if (await page.run(over)) throw new Error("点掉选好的牌却用出去了");
			await sleep(400);
			await tap(inHand(card), "手牌");
		}
		if (!(await page.run(over))) await tap(button("ok"), "确定");
	}
	await page.until("window.__event.result || _status.event !== window.__event", `回答“${how}”之后继续`, 4000);
	return state.text;
};
/** 让别人用牌：在自己出牌阶段开始时插进去执行。setup 准备手牌，others 是谁会出无懈 */
const play = async (source, card, targets, { mine = ["wuxie", "tao"], theirs = [] } = {}) => {
	await page.run(`
		const [me, a, b, c] = window.__seats;
		for (const p of game.players) { p.clearSkills(true); for (const x of p.getCards("hej")) x.remove(); p.hp = p.maxHp = 8; p.update(); p.directgain([game.createCard("tao")]); }
		for (const x of me.getCards("h")) x.remove();
		me.directgain(${JSON.stringify(mine)}.map(n => game.createCard(n)));
		for (const p of ${theirs.length ? theirs : "[]"}) p.directgain([game.createCard("wuxie")]);
		window.__theirs = ${theirs.length ? theirs : "[]"};
		window.__done = false;
		window.decadeUI?.layout?.updateHand?.();
		window.__job = async () => { await ${source}.useCard({ name: "${card}", isCard: true }, ${targets}, false); };`);
};
const finished = () => page.until("window.__done", "这张牌结算完", 15_000);
const has = card => page.run(`return !!${inHand(card)}`);

try {
	await prepare(page, site.url, { mode: "identity", config: { extension_十周年UI_newDecadeStyle: style, extension_十周年UI_autoSelect: select, ...(mobile && { phonelayout: true, touchscreen: true }) }, modeConfig: { identity: { player_number: "4" } } });
	await page.goto(`${site.url}/?play=1`);
	await page.until("_status.imchoosing", "选将", 30_000);
	await page.run(`
		lib.config.auto_confirm = ${confirm};
		lib.skill._driver = {
			trigger: { player: ["phaseZhunbeiBegin", "phaseUseBegin"] }, forced: true, popup: false, silent: true,
			filter(event, player, name) { player.clearSkills(true); return name === "phaseUseBegin" && player === game.me; },
			async content(event, trigger, player) {
				if (_status.auto) ui.click.auto();
				const me = game.me;
				window.__seats = [me, me.next, me.next.next, me.next.next.next];
				for (;;) {
					const job = window.__job;
					window.__job = null;
					if (job) { await job(); window.__done = true; } else await new Promise(r => setTimeout(r, 30));
				}
			},
		};
		lib.translate._driver = "测试";
		game.addGlobalSkill("_driver");
		// 五谷丰登选牌不是这里要测的，直接拿第一张
		setInterval(() => { const e = _status.event; if (e?.name === "chooseButton" && e.player === game.me && _status.paused && !e.result && ui.dialog) { const n = [...document.querySelectorAll(".dialog .button.selectable")][0]; if (n) { _status.clicked = false; ui.click.button.call(n); if (!e.result && ui.confirm) ui.click.ok(); _status.clicked = false; } } }, 100);
		if (!_status.auto) ui.click.auto();`);
	await page.until("window.__seats", "轮到自己", 40_000);
	page.errors.length = 0;
	// 电脑只在测试要求时出无懈
	await page.run("for (const n of ['wugu', 'tiesuo', 'juedou', 'guohe']) (lib.card[n].ai ??= {}).wuxie = (target, card, source, player, state) => (state > 0 && player !== game.me && window.__theirs?.includes(player) ? 10 : 0);");

	// 五谷丰登：每个人结算前都问一次。先跳过一次，再用掉
	await play("a", "wugu", "game.players.slice()");
	await answer("取消");
	await shot("五谷");
	await answer("打出");
	await finished();
	result.五谷丰登能跳过也能打出 = !(await has("wuxie"));

	// 只有无懈一张牌时也一样；点“不无懈”以后不再问
	await play("a", "wugu", "game.players.slice()", { mine: ["wuxie"] });
	await answer("不无懈");
	await finished();
	result.不无懈之后不再问 = await has("wuxie");

	// 别人先出了无懈，再问自己要不要抵消（截图里的情形）
	await play("a", "tiesuo", "[b, c]", { theirs: "[b]" });
	await answer("取消");
	const text = await answer("打出");
	result.能抵消别人的无懈 = /失效/.test(text);
	await finished();
	result.抵消用掉了一张 = !(await has("wuxie"));
	await play("a", "tiesuo", "[b, c]", { theirs: "[b]" });
	await answer("取消");
	await answer("取消");
	await answer("取消"); // 第二个目标
	await finished();
	result.不抵消也能继续 = await has("wuxie");

	// 单个目标；把选好的点掉再点上；拖出手牌区
	await play("a", "guohe", "[me]");
	await answer("重选");
	await finished();
	result.重选也能打出 = !(await has("wuxie"));
	await play("a", "guohe", "[me]");
	await answer("拖出");
	await finished();
	result.拖出能打出 = !(await has("wuxie"));

	// 闪
	await play("a", "sha", "[me]", { mine: ["shan", "tao"] });
	await answer("打出", "shan");
	await finished();
	result.闪能打出 = (await page.run("return game.me.hp")) === 8 && !(await has("shan"));
	await play("a", "sha", "[me]", { mine: ["shan", "tao"] });
	await answer("取消", "shan");
	await finished();
	result.不出闪就受伤 = (await page.run("return game.me.hp")) === 7 && (await has("shan"));

	const errors = page.errors.filter(e => !/[sS]pine|特效未加载/.test(e));
	result.页面报错 = errors.length;
	errors.slice(0, 4).forEach(e => console.log("报错", e.slice(0, 400)));
	bad = Object.values(result).includes(false) || errors.length ? 1 : 0;
} catch (error) {
	console.log(error.message.slice(0, 700));
	await shot("出错");
}
console.log(bad ? "✖" : "✔", name, JSON.stringify(result));
await page.close();
site.close();
process.exit(bad);
