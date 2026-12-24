// 联机各模式：候选武将数和房间设置一致、没有自由选将、手气卡 7 次，开局后双方一致。
// 用法：node modes.mjs <模式> [截图目录] [选将数量，默认 30；主公再多 5 个]   模式见下面的 MODES；GAME_DIR 是有图片的完整游戏目录
import fs from "node:fs";
import path from "node:path";
import { createGateway } from "../../online/gateway.ts";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const [name = "identity", out, wanted = "30"] = process.argv.slice(2), n = Number(wanted), l = Math.min(50, n + 5);
/** 模式, 房主那边的设置, 预期候选数（写一个范围：势力、名单不够时会少一些） */
const MODES = {
	identity: ["identity", { connect_identity_mode: "normal", connect_player_number: "8" }, [n, l]],
	zhong: ["identity", { connect_identity_mode: "zhong" }, [n, l]],
	stratagem: ["identity", { connect_identity_mode: "stratagem", connect_player_number: "5" }, [n, l]],
	purple: ["identity", { connect_identity_mode: "purple" }, [3, l]], // 势力最少的只有十几名武将，三个人分
	guozhan: ["guozhan", { connect_player_number: "8" }, [Math.min(n, 25) - 3, n]], // 凑不成对的双势力武将会去掉
	doudizhu: ["doudizhu", { connect_doudizhu_mode: "normal" }, [n, l]],
	// 开黑、兵临的农民还能看到队友的
	kaihei: ["doudizhu", { connect_doudizhu_mode: "kaihei" }, [n, n * 2]],
	huanle: ["doudizhu", { connect_doudizhu_mode: "huanle" }, [n, l]],
	binglin: ["doudizhu", { connect_doudizhu_mode: "binglin" }, [n, n * 2]],
	online: ["doudizhu", { connect_doudizhu_mode: "online" }, [3, n]],
	// 新 1v1 的专用将池只有四十多名。自己的加上公共的 6 个
	single: ["single", { connect_single_mode: "normal" }, [Math.min(n, 21), n + 3]],
	dianjiang: ["single", { connect_single_mode: "dianjiang" }, [Math.min(n, 21), n + 3]],
	changban: ["single", { connect_single_mode: "changban" }, [n, n + 3]],
	wuxianhuoli: ["single", { connect_single_mode: "wuxianhuoli" }, [n, n]],
	"1v1": ["versus", { connect_versus_mode: "1v1" }, [n - 2, Math.max(n, 10)]],
	"2v2": ["versus", { connect_versus_mode: "2v2" }, [n, n * 2]],
	"3v3": ["versus", { connect_versus_mode: "3v3" }, [n, n]],
	// 公共的名单，每页显示 10 个
	"4v4": ["versus", { connect_versus_mode: "4v4" }, [Math.min(n, 10), 10]],
	guandu: ["versus", { connect_versus_mode: "guandu" }, [1, 20]],
};
const [mode, config, [least, most]] = MODES[name];
if (out) fs.mkdirSync(out, { recursive: true });
const code = path.resolve(import.meta.dirname, "../../../noname"), media = process.env.GAME_DIR ?? code;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a);
const gateway = createGateway({ port: 0 }), gatewayPort = await gateway.start(), players = [], result = {};
let bad = 1;
setTimeout(() => (log("总时限已到"), process.exit(1)), 115_000).unref();
try {
	const join = async who => {
		const site = await createSite({ code, media, gatewayPort });
		const page = await launch({ width: 1280, height: 720, images: !!out });
		page.onDialog = text => !/是否要信任|邀请链接/.test(text);
		await prepare(page, site.url, { mode: "identity", config: { connect_nickname: who, last_ip: `ws://127.0.0.1:${site.port}/lobby` }, modeConfig: { [mode]: { connect_choose_timeout: "60", connect_observe: false, connect_choice_count: n, connect_choice_lord: l, ...config } } });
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
	await a.run(`setTimeout(() => { lib.configOL.mode = "${mode}"; game.send("server", "create", game.onlineKey, get.connectNickname(), lib.config.connect_avatar); }, 0)`);
	await a.until("_status.waitingForPlayer", "房间建好");
	const room = await a.run("return game.roomId");
	await b.until(`ui.rooms.some(r => r.key === "${room}")`, "看到房间");
	await b.run(`setTimeout(() => ui.click.connectroom.call(ui.rooms.find(r => r.key === "${room}")), 0)`);
	await b.until("game.connectPlayers && game.online && _status.waitingForPlayer", "进入房间");
	await sleep(500);
	await a.run("setTimeout(() => ui.connectStartButton.dispatchEvent(new MouseEvent('click', { bubbles: true })), 0)");

	// 两边都像玩家一样：有得选就选前几个，直到手气卡出现；记下每次见到的候选数
	const seen = { 房主: 0, 成员: 0 }, lucky = { 房主: 0, 成员: 0 }, changed = { 房主: 0, 成员: 0 }, cheat = [];
	const step = async p => {
		const state = await p.page.run(`
			const e = _status.event, d = e?.dialog ?? ui.dialog, prompt = String(e?.prompt ?? "") + (d?.textContent ?? "") + (ui.cardDialog?.textContent ?? "");
			if (ui.cheat2) return { cheat: true };
			if (/手气卡/.test(prompt) && e.isMine?.() && ui.confirm) return { lucky: Number(prompt.match(/还可以换 (\\d) 次/)?.[1]), hand: game.me.getCards("h").map(c => c.cardid) };
			const buttons = [...document.querySelectorAll(".dialog .button.character")].filter(n => n.checkVisibility() && !n.closest(".removing"));
			return { count: new Set(buttons.map(n => n.link)).size, mine: !!e?.isMine?.(), started: game.phaseNumber > 0 };`);
		if (state.cheat) cheat.push(p.who);
		if (state.lucky) {
			if (out && !lucky[p.who]) await p.page.screenshot(path.join(out, `${name}-手气卡-${p.who}.png`));
			lucky[p.who]++;
			// 房主换满 7 次；成员换 2 次后不换
			const yes = p.who === "房主" || lucky[p.who] <= 2;
			await p.page.run(`(ui.confirm.querySelector ? [...ui.confirm.childNodes] : []).find(n => n.link === "${yes ? "ok" : "cancel"}")?.dispatchEvent(new MouseEvent("click"))`);
			await sleep(350);
			const after = await p.page.run(`return game.me.getCards("h").map(c => c.cardid)`);
			if (yes && !after.every(id => state.hand.includes(id))) changed[p.who]++;
			else if (yes) log(p.who, lucky[p.who], state.hand.join(), after.join());
			return false;
		}
		if (state.count > seen[p.who]) {
			seen[p.who] = state.count;
			if (out && state.count > 5) await sleep(400), await p.page.screenshot(path.join(out, `${name}-选将-${p.who}.png`));
		}
		if (state.mine)
			await p.page.run(`
				const e = _status.event;
				if (e.name === "chooseControl") { const c = (ui.controls ?? []).flatMap(n => [...n.childNodes]).find(n => n.link || n.textContent); (c ?? {}).dispatchEvent?.(new MouseEvent("click")); return; }
				const max = get.select(e.selectButton ?? 1), free = [...document.querySelectorAll(".dialog .button.selectable")].filter(n => !n.classList.contains("selected"));
				// 国战的两张要同势力
				if (e.name === "chooseButton" && lib.configOL.mode === "guozhan" && max[0] === 2 && !ui.selected.buttons.length) free.sort((x, y) => { const n = z => free.filter(o => lib.character[o.link][1] === lib.character[z.link][1]).length; return n(y) - n(x) || (lib.character[x.link][1] < lib.character[y.link][1] ? -1 : 1); });
				while (ui.selected.buttons.length < Math.max(1, max[0]) && free.length) { _status.clicked = false; free.shift().dispatchEvent(new MouseEvent("click")); for (const n of [...free]) if (!n.classList.contains("selectable")) free.splice(free.indexOf(n), 1); }
				_status.clicked = false;
				[...(ui.confirm?.childNodes ?? [])].find(n => n.link === "ok")?.dispatchEvent(new MouseEvent("click"));`).catch(e => log("点选时：", e.message.slice(0, 300)));
		return state.started;
	};
	for (const until = Date.now() + 65_000; Date.now() < until; await sleep(150)) if ((await Promise.all(players.map(step))).some(Boolean)) break;
	log("候选", JSON.stringify(seen), "手气卡", JSON.stringify(lucky), "真的换了", JSON.stringify(changed));
	const inside = n => n >= least && n <= most;
	result.开局了 = await a.run("return game.phaseNumber > 0");
	result.候选数对 = inside(seen.房主) && inside(seen.成员);
	if (name === "4v4") result.公共将池数量对 = (await b.run("return lib.choiceFour.length")) === Math.max(n, 10);
	result.没有自由选将 = !cheat.length;
	result.手气卡次数对 = lucky.房主 === 7 && lucky.成员 === 3 && changed.房主 >= 6 && changed.成员 >= 1;
	const cards = `JSON.stringify(game.players.map(p => [p.playerid, p.name1, p.getCards("h").map(c => c.cardid).sort().join(" ")]).sort())`;
	// 牌局在走，张数随时会变，多比几次
	result.双方一致 = false;
	for (let i = 0; i < 40 && !result.双方一致; i++) {
		const [x, y] = await Promise.all([a.run("return " + cards), b.run("return " + cards)]);
		result.双方一致 = x === y;
		if (!result.双方一致) await sleep(100);
		if (i === 39 && !result.双方一致) log(x, y);
	}
	result.牌堆没被换空 = (await a.run("return ui.cardPile.childNodes.length")) > 20;
	if (name === "identity") {
		// 成员在对局中回主界面：先问一句；房主那边由电脑接着打
		await b.run("document.querySelector('#noname-home-button').click()");
		await b.until("document.querySelector('#noname-ask')?.open", "先问一句");
		await b.run("setTimeout(() => document.querySelector('#noname-ask .primary').click(), 0)");
		for (let i = 0; i < 100 && !(await b.send("Runtime.evaluate", { expression: "!!document.querySelector('#noname-home')", returnByValue: true }).catch(() => null))?.result.value; i++) await sleep(200);
		result.成员能回主界面 = !!(await b.send("Runtime.evaluate", { expression: "!!document.querySelector('#noname-home')", returnByValue: true })).result.value;
		result.房主这局继续 = await a.run("return !_status.over && game.players.length > 1 && !game.players.some(p => p.ws && !p.ws.closed)");
	}
	if (name === "wuxianhuoli") {
		// 成员用鼠标把牌拖出手牌区：房主那边也算用掉了
		await a.run("if (!_status.auto) ui.click.auto()");
		await b.run(`
			window.__timer = setInterval(() => {
				const mine = _status.event?.name === "chooseToUse" && _status.event.type === "phase" && _status.event.isMine?.();
				if (mine) { if (_status.auto) ui.click.auto(); if (_status.imchoosing) { clearInterval(window.__timer); window.__mine = true; } }
				else if (!_status.auto && _status.event?.isMine?.() && _status.imchoosing) ui.click.cancel();
			}, 60);`);
		await b.until("window.__mine", "轮到成员出牌", 25_000);
		await sleep(500);
		const pick = JSON.parse(await b.run(`
			const at = n => { const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
			const cards = game.me.getCards("h").filter(c => c.classList.contains("selectable"));
			const card = cards.find(c => get.type(c) === "equip" || ["wuzhong", "tao", "jiu"].includes(c.name)) ?? cards.find(c => c.name === "sha") ?? cards[0];
			return card ? JSON.stringify({ id: card.cardid, name: card.name, from: at(card), to: at(game.me.next.node.avatar) }) : "null";`));
		if (!pick) log("成员手里没有能用的牌，这次不测拖动");
		else {
			const mouse = (type, at, buttons) => b.send("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons, clickCount: 1 });
			await mouse("mousePressed", pick.from, 1);
			for (let i = 1; i <= 10; i++) await mouse("mouseMoved", { x: pick.from.x + ((pick.to.x - pick.from.x) * i) / 10, y: pick.from.y + ((pick.to.y - pick.from.y) * i) / 10 }, 1), await sleep(16);
			await mouse("mouseReleased", pick.to, 0);
			await sleep(1500);
			const holds = `return !game.players.concat(game.dead).some(p => p.getCards("h").some(c => c.cardid === "${pick.id}"))`;
			log("成员拖出", pick.name);
			result.成员拖出的牌双方都用掉了 = (await a.run(holds)) && (await b.run(holds));
		}
	}
	const errors = players.flatMap(p => p.page.errors);
	for (const e of new Set(errors)) log("报错", e.slice(0, 500));
	result.页面报错 = errors.length;
	bad = Object.values(result).some(v => v === false) || errors.length;
} catch (error) {
	log(error.message.slice(0, 900));
	if (out) for (const p of players) await p.page.screenshot(path.join(out, `${name}-出错-${p.who}.png`)).catch(() => {});
}
log(bad ? "✖" : "✔", name, JSON.stringify(result));
await Promise.all(players.map(p => p.page.close().catch(() => {})));
players.forEach(p => p.site.close());
await gateway.stop();
process.exit(bad ? 1 : 0);
