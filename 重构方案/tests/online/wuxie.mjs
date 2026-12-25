// 联机时的无懈可击：两位真人同时被问，一人先出，另一人不会卡住，还能接着抵消。
// 用法：node wuxie.mjs <自动选择 0|1><自动确认 0|1> [截图目录]   GAME_DIR 是有图片的完整游戏目录
import path from "node:path";
import { createGateway } from "../../online/gateway.ts";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const [switches = "11", out] = process.argv.slice(2), [select, confirm] = [...switches].map(c => c === "1");
const code = path.resolve(import.meta.dirname, "../../../noname"), media = process.env.GAME_DIR ?? code;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a);
const gateway = createGateway({ port: 0 }), gatewayPort = await gateway.start(), players = [], result = {};
let bad = 1;
setTimeout(() => (log("总时限已到", JSON.stringify(result)), process.exit(1)), 150_000).unref();
const ASKING = "_status.event.name === 'chooseToUse' && _status.event.type === 'wuxie' && _status.event.player === game.me && _status.paused";
const BUTTON = link => `[...(ui.confirm?.childNodes ?? [])].find(n => n.link === "${link}" && n.checkVisibility())`;
const WUXIE = `game.me.getCards("h").find(c => c.name === "wuxie")`;
try {
	const join = async who => {
		const site = await createSite({ code, media, gatewayPort });
		const page = await launch({ width: 1280, height: 720, images: !!out });
		page.who = who;
		page.onDialog = text => !/是否要信任|邀请链接/.test(text);
		await prepare(page, site.url, { mode: "identity", config: { connect_nickname: who, auto_confirm: confirm, extension_十周年UI_autoSelect: select, last_ip: `ws://127.0.0.1:${site.port}/lobby` }, modeConfig: { identity: { connect_identity_mode: "normal", connect_player_number: "4", connect_choose_timeout: "60", connect_observe: false } } });
		await page.run(`localStorage.setItem(lib.configprefix + "directstart", true); await game.promises.saveConfig("mode", "connect");`);
		await page.goto(`${site.url}/?play=1`);
		await page.until("lib.config.mode === 'connect' && ui.ipbutton", "联机页面", 30_000);
		await page.run("setTimeout(() => ui.ipbutton.dispatchEvent(new MouseEvent('click')), 0)");
		await page.until("game.onlinehall && ui.rooms", "大厅");
		page.errors.length = 0;
		players.push({ who, site, page });
		return page;
	};
	const [a, b] = await Promise.all([join("房主"), join("成员")]);
	await a.run(`setTimeout(() => { lib.configOL.mode = "identity"; game.send("server", "create", game.onlineKey, get.connectNickname(), lib.config.connect_avatar); }, 0)`);
	await a.until("_status.waitingForPlayer", "房间建好");
	const room = await a.run("return game.roomId");
	await b.until(`ui.rooms.some(r => r.key === "${room}")`, "看到房间");
	await b.run(`setTimeout(() => ui.click.connectroom.call(ui.rooms.find(r => r.key === "${room}")), 0)`);
	await b.until("game.connectPlayers && game.online && _status.waitingForPlayer", "进入房间");
	await sleep(500);
	// 每个人回合开始都停在这里，由测试决定用什么牌
	await a.run(`
		lib.skill._driver = {
			trigger: { player: "phaseUseBegin" }, forced: true, popup: false, silent: true,
			async content() {
				for (window.__ready = true; ; ) {
					const job = window.__job;
					window.__job = null;
					if (job) { await job(); window.__done = true; } else await new Promise(r => setTimeout(r, 30));
				}
			},
		};
		lib.translate._driver = "测试";
		game.addGlobalSkill("_driver");
		// 随机到的武将可能有开局技能，会停下来问，和这里要测的无关
		lib.skill._plain = { trigger: { global: "gameDrawBegin" }, silent: true, popup: false, filter: () => (game.broadcastAll(() => game.players.forEach(p => p.clearSkills(true))), false), content: async () => {} };
		lib.translate._plain = "白板";
		game.addGlobalSkill("_plain");
		for (const n of ["tiesuo", "guohe", "wugu"]) (lib.card[n].ai ??= {}).wuxie = () => 0;
		setTimeout(() => ui.connectStartButton.dispatchEvent(new MouseEvent("click", { bubbles: true })), 0);`);
	// 选将、手气卡：随便选，不换牌
	for (const until = Date.now() + 60_000; Date.now() < until && !(await a.run("return !!window.__ready")); await sleep(150))
		await Promise.all(players.map(({ page }) => page.run(`
			const e = _status.event;
			if (!e?.isMine?.() || !(_status.paused || _status.imchoosing) || e.result) return;
			_status.clicked = false;
			if (e.name === "chooseBool") return void ui.click.cancel();
			if (e.name === "chooseControl") return void (ui.controls ?? []).flatMap(n => [...n.childNodes]).find(n => n.link)?.dispatchEvent(new MouseEvent("click"));
			const free = [...document.querySelectorAll(".dialog .button.selectable")].find(n => !n.classList.contains("selected"));
			if (e.name === "chooseButton" && !ui.selected.buttons.length && free) ui.click.button.call(free);
			_status.clicked = false;
			if (e.name === "chooseButton" && !e.result && ui.selected.buttons.length) ui.click.ok();
			else if (["chooseToUse", "chooseToRespond", "chooseTarget", "chooseCard"].includes(e.name) && !e.forced && !e.result) ui.click.cancel();`).catch(() => {})));
	await a.until("window.__ready", "开局", 5000);
	log("开局");
	await sleep(800);

	const click = async (page, js, what) => {
		let at = null;
		for (let last = "", i = 0; i < 40; i++, await sleep(60)) {
			at = await page.run(`const n = ${js}; if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`);
			if (at && JSON.stringify(at) === last) break;
			last = JSON.stringify(at);
		}
		if (!at) throw new Error(page.who + "找不到" + what);
		for (const [type, buttons] of [["mousePressed", 1], ["mouseReleased", 0]]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons, clickCount: 1 });
		await sleep(250);
	};
	/** 被问到了，而且真的能回答 */
	const asked = async page => {
		await page.until(ASKING, page.who + "被问无懈", 12_000);
		await sleep(400);
		const state = await page.run(`return { cancel: !!${BUTTON("cancel")}, usable: !!${WUXIE}?.classList.contains("selectable"), picked: ui.selected.cards.length, text: String(_status.event.prompt) }`);
		if (!state.cancel || !state.usable) {
			if (out) await page.screenshot(path.join(out, `联机无懈-${switches}-卡住-${page.who}.png`));
			throw new Error(page.who + "卡住了：" + JSON.stringify(state));
		}
		await page.run("window.__event = _status.event");
		return state;
	};
	const OVER = "(!!window.__event.result || _status.event !== window.__event)";
	const use = async page => {
		const { picked } = await asked(page);
		if (!picked) await click(page, WUXIE, "无懈");
		if (!(await page.run("return " + OVER))) await click(page, BUTTON("ok"), "确定");
		await page.until(OVER, page.who + "打出无懈", 5000);
	};
	const pass = async page => (await asked(page), await click(page, BUTTON("cancel"), "取消"), await page.until(OVER, page.who + "不出", 5000));
	/** 电脑用牌；两位真人手里各有 n 张无懈 */
	const play = async (card, n = 1) => {
		await a.run(`
			const me = game.me, friend = game.players.find(p => p !== me && p.isOnline()), bots = game.players.filter(p => p !== me && p !== friend);
			for (const p of game.players) {
				game.broadcastAll(p => { p.clearSkills(true); p.hp = p.maxHp = 8; p.update(); for (const c of p.getCards("hej")) c.remove(); }, p);
				p.directgain([game.createCard("tao"), ...(bots.includes(p) ? [] : Array.from({ length: ${n} }, () => game.createCard("wuxie")))]);
			}
			window.__done = false;
			window.__job = () => bots[0].useCard({ name: "${card}", isCard: true }, ${card === "tiesuo" ? "bots" : "[bots[1]]"}, false);`);
	};
	const finished = () => a.until("window.__done", "这张牌结算完", 15_000);
	const left = page => page.run(`return game.me.getCards("h").filter(c => c.name === "wuxie").length`);

	for (const [first, second] of [[a, b], [b, a]]) {
		// 两人同时被问，一人先出：另一人的询问收回，改问要不要抵消
		await play("guohe");
		await Promise.all([asked(a), asked(b)]);
		await use(first);
		await second.until(`${ASKING} && _status.event.state < 0`, second.who + "改问要不要抵消", 8000);
		await use(second);
		await finished();
		result[`${first.who}先出后${second.who}能抵消`] = !(await left(a)) && !(await left(b));
		// 自己刚出的不会再问自己（“不无懈自己”默认开着），只问另一人；不抵消就接着问第二个目标
		await play("tiesuo", 2);
		await use(first);
		await second.until(`${ASKING} && _status.event.state < 0`, second.who + "被问抵消", 8000);
		await pass(second);
		await Promise.all([first, second].map(p => p.until(`${ASKING} && _status.event.state > 0`, p.who + "被问第二个目标", 8000).then(() => pass(p))));
		await finished();
		result[`${first.who}先出后都不抵消也继续`] = (await left(first)) === 1 && (await left(second)) === 2;
	}

	// 成员点了“不询问无懈”，机器立即替他回答“不出”。房主这边的询问还没弹出来，回答就到了，不能漏记
	const late = ms => a.run(`lib.skill._late ??= { trigger: { player: "chooseToUseBegin" }, forced: true, popup: false, silent: true, filter: (event, player) => event.type === "wuxie" && player === game.me && window.__late > 0, content: async () => { await new Promise(r => setTimeout(r, window.__late)); } }; lib.translate._late = "慢"; game.addGlobalSkill("_late"); window.__late = ${ms};`);
	await late(600);
	await b.run("ui.wuxie.classList.add('glow')");
	await play("guohe");
	await pass(a);
	await finished().then(() => (result.对方早就回答了也能继续 = true), () => (result.对方早就回答了也能继续 = false));
	await late(0);
	await b.run("ui.wuxie.classList.remove('glow')");

	// 房主刚回答完、引擎还没收尾，成员的回答到了：既不能漏记，也不能盖掉房主的
	const together = async yes => {
		await play("guohe");
		await Promise.all([asked(a), asked(b)]);
		await a.run(`
			// 房主回答的同时，正好收到成员的“不出”
			const friend = game.players.find(p => p !== game.me && p.isOnline()), id = _status.event.id;
			_status.clicked = false;
			if (${yes}) { if (!ui.selected.cards.length) { ${WUXIE}.classList.add("selected"); ui.selected.cards.add(${WUXIE}); } ui.click.ok(); } else ui.click.cancel();
			friend.unwait({ bool: false, confirm: "cancel", id }, friend);`);
		await b.run("if (_status.event.type === 'wuxie' && _status.paused && !_status.event.result) ui.click.cancel()");
	};
	await together(false);
	await finished().then(() => (result.同时回答不出也能继续 = true), () => (result.同时回答不出也能继续 = false));
	await together(true);
	// 房主出了无懈，成员会被问要不要抵消
	await b.until(`${ASKING} && _status.event.state < 0`, "成员被问抵消", 6000).then(() => pass(b), () => {});
	await finished();
	result.同时回答时房主的无懈有效 = (await left(a)) === 0;

	if (out) for (const p of players) await p.page.screenshot(path.join(out, `联机无懈-${switches}-${p.who}.png`));
	const errors = players.flatMap(p => p.page.errors).filter(e => !/[sS]pine|特效未加载/.test(e));
	for (const e of new Set(errors)) log("报错", e.slice(0, 400));
	result.页面报错 = errors.length;
	bad = Object.values(result).includes(false) || errors.length ? 1 : 0;
} catch (error) {
	log(error.message.slice(0, 700));
	if (out) for (const p of players) await p.page.screenshot(path.join(out, `联机无懈-${switches}-出错-${p.who}.png`)).catch(() => {});
}
log(bad ? "✖" : "✔", switches, JSON.stringify(result));
await Promise.all(players.map(p => p.page.close().catch(() => {})));
players.forEach(p => p.site.close());
await gateway.stop();
process.exit(bad);
