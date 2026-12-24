// 真实联机：每位玩家一个独立的无头浏览器，经过真实网关打一局 4 人身份局，按场景切断网络。
// 用法：node e2e.mjs <场景> [--members 1] [--old 1] [--out 截图目录]
//   blips     反复短断线（房主和成员都断），牌局必须一致、谁也不重载
//   pending   正在被询问时断线 18 秒，回来后还能作答
//   grace     断线超过保留时间，AI 接管；恢复后自动回到原座位
//   hostdrop  房主断线 18 秒，没有人被踢或被托管
//             [--players 8 --members 7 --seconds 25]
//   timeout   网络正常但一直不作答：超时转托管，页面自动重载并回到原座位
//   timeout-select  同上，但发生在选将阶段
//   rules     扩展检查：内容不一致时列出差异、由玩家决定；版本不够的扩展被跳过，游戏照常进入
//   again     打完自动回到同一个房间再开一局；房主离开后由成员接手，再开一局（用 --members 2）
//   menu      十周年 UI 的整理手牌、右上角菜单（投降、离开）
//             [--style on|off|othersOff|onlineUI|babysha|codename] [--phone 1]
//             [--lobby wss://地址/lobby] 网页用本机的，联机走已经部署好的网关（play、menu 可用）
//             [--skill 技能名] play 时让每位玩家都带上这个技能，并且拼点必赢，统计各自发动了几次
//   play      不断线，打完若干回合，比较每位玩家看到的局面，并统计流量
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createGateway } from "../../online/gateway.ts";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const [scenario = "blips", ...rest] = process.argv.slice(2);
const args = Object.fromEntries(rest.join(" ").split("--").filter(Boolean).map(s => s.trim().split(/\s+/)));
const media = process.env.GAME_DIR ?? "D:/claude/noname";
const code = args.old ? media : path.resolve(import.meta.dirname, "../../../noname");
const out = args.out ?? path.join(os.tmpdir(), "noname-e2e");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a);

const gateway = createGateway({ port: 0, ...(scenario === "grace" && { peerGraceMs: 4000 }) });
const gatewayPort = await gateway.start();

async function join(name, options = {}) {
	const site = await createSite({ code, media, gatewayPort, ...options });
	const page = await launch({ images: !!args.out, ...(args.phone && { width: 900, height: 420, mobile: true }) });
	const p = { name, site, page, run: page.run, until: page.until, acceptDifferent: false };
	page.onDialog = text => (/内容不一致/.test(text) ? p.acceptDifferent : !/是否要信任|邀请链接/.test(text));
	// 房主实际发出的消息，用来换算“不合并广播”要多少
	p.sent = [];
	await page.send("Network.enable");
	if (args.lobby) await page.send("Security.setIgnoreCertificateErrors", { ignore: true });
	p.ended = [];
	p.frames = [];
	page.onEvent = m => {
		const note = text => p.ended.push(`${((Date.now() - T0) / 1000).toFixed(1)}s ${text}`);
		if (m.method === "Runtime.consoleAPICalled" && m.params.type === "debug") note(String(m.params.args[0]?.value).slice(0, 900));
		if (m.method === "Page.frameRequestedNavigation" || m.method === "Page.frameScheduledNavigation") note(`导航 ${m.params.reason}`);
		if (m.method === "Network.webSocketClosed" || m.method === "Network.webSocketCreated") note(m.method.slice(17));
		if (m.method === "Network.webSocketFrameSent") p.sent.push(m.params.response.payloadData);
		if (args.debug && /webSocketFrame(Sent|Received)/.test(m.method) && m.params.response.payloadData.includes('"p"')) p.frames.push([((Date.now() - T0) / 1000).toFixed(1), /Sent/.test(m.method) ? "→" : "←", JSON.parse(m.params.response.payloadData).p.replace(/\s+/g, " ")]), p.frames.splice(0, p.frames.length - 4000);
		if (m.method === "Network.webSocketFrameReceived" && m.params.response.payloadData.startsWith('{"t":"end"')) p.ended.push(`${((Date.now() - T0) / 1000).toFixed(1)}s ${m.params.response.payloadData}`);
	};
	await prepare(page, site.url, {
		mode: "identity",
		config: { connect_nickname: name, last_ip: args.lobby ?? `ws://127.0.0.1:${site.port}/lobby`, connect_mode: "identity", ...(args.style && { extension_十周年UI_newDecadeStyle: args.style }), ...(args.phone && { phonelayout: true }), ...(args.old && { extension_十周年UI_shiliyouhua: true }) },
		modeConfig: { identity: { connect_player_number: String(args.players ?? 4), connect_observe: false, connect_choose_timeout: "10" } },
	});
	await page.run(`localStorage.setItem(lib.configprefix + "directstart", true); await game.promises.saveConfig("mode", "connect");`);
	await page.goto(`${site.url}/?play=1`);
	await page.until("lib.config.mode === 'connect' && ui.ipbutton", "联机页面", 30_000);
	await page.run("setTimeout(() => ui.ipbutton.dispatchEvent(new MouseEvent('click')), 0)");
	await page.until("game.onlinehall && ui.rooms", "大厅");
	// 进大厅之前的报错单独列出
	p.early = [...new Set(page.errors.splice(0))];
	return p;
}

const state = `JSON.stringify([...game.players, ...game.dead].filter(p => p.playerid).map(p => ({ id: p.playerid, n: p.name1, hp: p.hp, m: p.maxHp, d: p.isDead(), h: p.getCards("h").map(c => c.cardid).sort(), e: p.getCards("e").map(c => c.cardid).sort(), j: p.getCards("j").map(c => c.cardid).sort(), l: p.isLinked(), t: p.isTurnedOver() })).sort((a, b) => (a.id < b.id ? -1 : 1)))`;
const everyone = [];
const finish = async bad => {
	await Promise.all(everyone.map(p => p.page.close().catch(() => {})));
	everyone.forEach(p => p.site.close());
	await gateway.stop();
	process.exit(bad ? 1 : 0);
};
setTimeout(() => (log("总时限已到"), finish(true)), scenario === "again" ? 330_000 : 170_000).unref();

try {
	if (scenario === "rules") {
		const outdated = data => (data.extensions["十周年UI"].info.minNonameVersion = "99.0");
		everyone.push(...(await Promise.all([join("房主"), join("同配置"), join("多装扩展", { extensions: ["十周年UI", "3D精选"] }), join("扩展过旧", { tweakExtensions: outdated })])));
		const [host, same, extra, old] = everyone;
		await host.run(`setTimeout(() => { lib.configOL.mode = "identity"; game.send("server", "create", game.onlineKey, get.connectNickname(), lib.config.connect_avatar); }, 0)`);
		await host.until("_status.waitingForPlayer", "房间建好");
		const room = await host.run("return game.roomId");
		const rules = await host.run("return JSON.stringify(lib.configOL.rules)");
		log("房主公布：", rules);
		const enter = async p => {
			await p.until(`ui.rooms.some(r => r.key === "${room}" && r.config?.rules)`, "看到房间");
			await p.run(`setTimeout(() => ui.click.connectroom.call(ui.rooms.find(r => r.key === "${room}")), 0)`);
			await sleep(1500);
			return p.run("return !!(game.connectPlayers && game.online && _status.waitingForPlayer)");
		};
		const asked = p => p.page.dialogs.filter(d => /内容不一致/.test(d));
		const result = {};
		result.房主有哈希 = /^[0-9a-f]{64}$/.test(JSON.parse(rules).hash);
		result.相同配置直接进 = (await enter(same)) && !asked(same).length;
		result.不同时先询问 = !(await enter(extra)) && asked(extra).length === 1;
		log("提示内容：", JSON.stringify(asked(extra)[0]));
		result.列出扩展名 = /你多启用了扩展.*3D精选/.test(asked(extra)[0] ?? "");
		extra.acceptDifferent = true;
		result.确认后能进 = await enter(extra);
		const alerted = old.page.dialogs.find(d => /《十周年UI》需要无名杀 99\.0/.test(d));
		log("旧版提示：", alerted);
		result.过旧扩展被跳过 = !!alerted && !(await old.run("return !!window.decadeUI"));
		result.跳过后仍能联机 = (await enter(old)) && !asked(old).length;
		const bad = Object.values(result).includes(false);
		log(bad ? "✖" : "✔", scenario, JSON.stringify(result));
		await finish(bad);
	}
	const count = Number(args.members ?? 1);
	everyone.push(...(await Promise.all(["房主", ...Array.from({ length: count }, (_, i) => `成员${i + 1}`)].map(join))));
	const [host, ...members] = everyone, [member] = members;
	log("都进入大厅");
	await host.run(`setTimeout(() => {
		lib.configOL.mode = "identity";
		game.send("server", "create", game.onlineKey, get.connectNickname(), lib.config.connect_avatar);
	}, 0)`);
	await host.until("_status.waitingForPlayer", "房间建好");
	const room = await host.run("return game.roomId");
	for (const m of members) {
		await m.until(`ui.rooms.some(r => r.key === "${room}")`, "看到房间");
		await m.run(`setTimeout(() => ui.click.connectroom.call(ui.rooms.find(r => r.key === "${room}")), 0)`);
		await m.until("game.connectPlayers && game.online && _status.waitingForPlayer", "进入房间");
	}
	const lobbyClean = !(await Promise.all(everyone.map(p => p.run("return !!document.querySelector('img[src*=zhengli], img[src*=caidan], img[src*=button3], .caidanbutton, .anniubutton')")))).some(Boolean);
	const loads = everyone.map(p => p.page.loads);
	// 记下是谁触发了重载，平时用不到，偶发问题靠它定位
	for (const p of everyone) await p.run(`const { reload } = game; game.reload = function () { console.debug("RELOAD " + new Error().stack + " | ws " + game.ws?.readyState + " mode " + game.ws?.mode + " linked " + game.ws?.linked); return reload.apply(this, arguments); };`);
	const seat = await member.run("return game.onlineID");
	await host.run("setTimeout(() => ui.connectStartButton.dispatchEvent(new MouseEvent('click', { bubbles: true })), 0)");
	for (const m of members) await m.until("_status.gameStarted", "开局");
	const mute = p => p.run("const { send } = game; game.send = function (type) { return type === 'result' || type === 'tempResult' ? undefined : send.apply(this, arguments); }");
	if (scenario === "timeout-select") await mute(member); // 从选将开始就不作答
	for (const p of everyone) await p.run("_status.auto = true");
	await host.until(`game.players.length === ${args.players ?? 4} && game.players.every(p => p.name1) && game.phaseNumber > 0`, "第一回合", 60_000);
	log("第一回合");

	const result = {};
	/** 各套皮肤的菜单按钮 */
	const MENU = "img[src*='CD/button3.png'], img[src*=codecaidan], img[src*=hs_caidan], img[src*='CD/new_button3.png'], img[src*='shousha/button.png'], .caidanbutton";
	/** 重连后整理手牌、菜单、手牌数、牌堆都要重新出现 */
	const hasButtons = p => p.until(`document.querySelector("${MENU}") && ui.handcardNumber?.isConnected && document.querySelector("img[src*=zhengli], .lbtn-paixu, .lbtn-paixu1, .anniubutton")`, "按钮出现", 5000).then(() => true, () => false);
	const reloaded = () => everyone.map((p, i) => p.page.loads - loads[i]);
	/** 两边不断采样直到一致；一直不一致才是真的不同步 */
	const compare = async () => {
		await host.run("game.pause2()");
		let views;
		for (let i = 0; i < 60; i++) {
			views = await Promise.all(everyone.map(p => p.run("return " + state)));
			if (views[0].length > 50 && views.every(v => v === views[0])) return true;
			await sleep(100);
		}
		views.slice(1).forEach((v, i) => JSON.parse(views[0]).forEach((x, k) => JSON.stringify(x) !== JSON.stringify(JSON.parse(v)[k]) && log("不同步", everyone[i + 1].name, JSON.stringify(x), JSON.stringify(JSON.parse(v)[k]))));
		return false;
	};
	const notice = p => p.run("return document.querySelector('#noname-online-notice')?.textContent ?? ''");
	const answer = p => p.run("_status.auto = true; if (_status.imchoosing) { ui.click.auto(); ui.click.auto(); _status.auto = true; }");
	const asked = p => p.until("_status.imchoosing === true && _status.event.player === game.me", "被询问", 60_000);
	const NO_NOTICE = "!document.querySelector('#noname-online-notice')";

	if (scenario === "blips") {
		let cuts = 0;
		for (const end = Date.now() + 30_000; Date.now() < end && !(await host.run("return !!_status.over")); cuts++) {
			const p = everyone[cuts % 4 === 3 ? 0 : 1 + (cuts % members.length)];
			p.site.cut();
			await sleep([50, 600, 2500][cuts % 3]);
			p.site.restore();
			await sleep(1500);
		}
		await sleep(3000);
		result.次数 = cuts;
		result.同步 = await compare();
		result.未重载 = reloaded().every(n => n === 0);
	} else if (scenario === "pending") {
		await member.run("_status.auto = false");
		await asked(member);
		member.site.cut();
		await sleep(args.out ? 3500 : 1500);
		log("房主看到：", await notice(host), "｜成员看到：", await notice(member));
		if (args.out) await member.page.screenshot(path.join(out, "断线提示-成员.png")), await host.page.screenshot(path.join(out, "断线提示-房主.png"));
		await sleep(17_000);
		member.site.restore();
		await member.until(NO_NOTICE, "恢复连接");
		result.没有被托管 = !(await member.run("return !!_status.auto"));
		await answer(member);
		await sleep(4000);
		await sleep(1500);
		result.同步 = await compare();
		result.未重载 = reloaded().every(n => n === 0);
	} else if (scenario === "grace") {
		await member.run("_status.auto = false");
		await asked(member);
		member.site.cut();
		await host.until(`lib.playerOL["${seat}"].ws.closed`, "AI 接管");
		await sleep(1500);
		const dialogs = member.page.dialogs.length;
		member.site.restore();
		await sleep(3000);
		await member.until(`game.online && game.me && game.players.length > 0 && ${NO_NOTICE}`, "自动返回", 30_000);
		result.没有弹窗 = member.page.dialogs.length === dialogs;
		result.原座位 = (await member.run("return game.me.playerid")) === seat;
		result.只重载一次 = reloaded()[1] === 1;
		await member.run("_status.auto = true");
		await sleep(5000);
		result.同步 = await compare();
		result.按钮回来 = await hasButtons(member);
		result.房主看到在线 = await host.run(`return !!lib.playerOL["${seat}"].isOnline2()`);
	} else if (scenario.startsWith("timeout")) {
		if (scenario === "timeout") {
			await member.run("_status.auto = false");
			await asked(member);
			await mute(member);
		}
		// 模拟页面卡住：作答发不出去。重载后恢复正常
		if (!reloaded()[1]) await host.until(`lib.playerOL["${seat}"].ws.closed`, "超时转托管", 30_000);
		await sleep(2000);
		await member.until(`game.online && game.me && game.players.length > 0 && ${NO_NOTICE}`, "自动返回", 30_000);
		result.原座位 = (await member.run("return game.me.playerid")) === seat;
		result.只重载一次 = reloaded()[1] === 1;
		result.按钮回来 = await hasButtons(member);
		const before = member.sent.length;
		await answer(member); // 询问可能已经打开，要按界面的方式进入托管
		// 画面同步还不够，要确认回来后真的能作答
		for (const end = Date.now() + 40_000; Date.now() < end && !member.sent.slice(before).some(t => t.includes('"p":"[\\"result\\"')); ) await sleep(200);
		result.能继续作答 = member.sent.slice(before).some(t => t.includes('"p":"[\\"result\\"')) || (await member.run("return game.me.isDead()"));
		await sleep(4000);
		result.没有再次掉线 = reloaded()[1] === 1;
		if (args.debug && !result.没有再次掉线) {
			const ends = member.ended.filter(x => /"reason":"timeout"/.test(x)).map(x => parseFloat(x)), created = member.ended.filter(x => /Created/.test(x)).map(x => parseFloat(x));
			log("返回座位", created[1], "再次掉线", ends[1]);
			for (const [at, way, text] of member.frames.filter(([at]) => at >= created[1] - 0.1 && at <= ends[1] + 0.1)) console.log(`   ${at} ${way} ${text.length > 260 ? text.slice(0, 170) + " … " + text.slice(-90) : text}`);
		}
		if (args.debug) log("成员经过：", member.ended.slice(-14).join("\n      "), "\n      此刻：", await member.run("return JSON.stringify({ event: _status.event?.name, step: _status.event?.step, paused: _status.paused, imchoosing: _status.imchoosing, auto: _status.auto, over: _status.over, dialog: ui.dialog?.textContent?.slice(0, 80), errors: 0 })"));
		result.同步 = await compare();
	} else if (scenario === "hostdrop") {
		await member.run("_status.auto = false");
		await asked(member);
		host.site.cut();
		await sleep(18_000);
		log("成员看到：", await notice(member));
		result.座位保留 = await host.run(`return !lib.playerOL["${seat}"].ws.closed`);
		host.site.restore();
		await host.until(NO_NOTICE, "房主恢复");
		await sleep(1000);
		await answer(member);
		await sleep(4000);
		result.同步 = await compare();
		result.未重载 = reloaded().every(n => n === 0);
	} else if (scenario === "again") {
		const inRoom = "game.connectPlayers?.length && _status.waitingForPlayer";
		const seated = p => p.run("return game.connectPlayers.filter(x => x.playerid).length");
		const bar = (p, label) => p.run(`const b = [...document.querySelectorAll("#noname-room-bar button")].find(b => b.textContent === "${label}"); b?.click(); return !!b`);
		const roomOf = p => p.run("return String(game.roomId)");
		const start = async (owner, others) => {
			await owner.until(`game.connectPlayers.filter(x => x.playerid).length === ${others.length + 1}`, "人到齐", 60_000);
			await sleep(500);
			await owner.run("setTimeout(() => ui.connectStartButton.dispatchEvent(new MouseEvent('click', { bubbles: true })), 0)");
			for (const p of [owner, ...others]) await p.until("_status.gameStarted || !game.online && !_status.waitingForPlayer && !game.connectPlayers", "开局", 30_000);
			for (const p of [owner, ...others]) await p.run("_status.auto = true");
			await owner.until("game.players.length === 4 && game.players.every(p => p.name1) && game.phaseNumber > 0", "打起来", 60_000);
			return owner.run("return game.players.map(p => p.nickname || '').filter(Boolean).length");
		};
		const over = owner => owner.run("setTimeout(() => game.over(true), 0)");

		await over(host);
		await sleep(1500);
		result.每人都看到倒计时 = (await Promise.all(everyone.map(p => p.run("return document.querySelector('#noname-room-bar')?.textContent ?? ''")))).every(x => /秒后回到房间/.test(x));
		result.没有重复的退出按钮 = (await Promise.all(everyone.map(p => p.run("return ![...document.querySelectorAll('.control')].some(c => /退出房间|重新开始|restart/.test(c.textContent) && c.getClientRects().length && getComputedStyle(c).opacity > 0.1)")))).every(Boolean);
		if (args.out) await member.page.screenshot(path.join(out, "终局倒计时-成员.png"));
		// 一人马上点返回，其余的等倒计时
		await bar(member, "立即返回");
		await member.until("document.querySelector('#noname-room-bar')?.textContent.includes('正在等')", "成员先回来，等房主", 60_000);
		if (args.out) await member.page.screenshot(path.join(out, "等房主-成员.png"));
		for (const p of everyone) await p.until(inRoom, p.name + "回到房间", 90_000);
		result.还是原来的房间 = (await Promise.all(everyone.map(roomOf))).every(id => id === room);
		result.全员都在 = (await seated(host)) === everyone.length;
		log("都回到房间，开第二局");
		result.第二局开起来了 = (await start(host, members)) >= everyone.length;

		await over(host);
		await sleep(1500);
		await bar(host, "离开房间");
		const [heir, ...rest] = members;
		await bar(heir, "立即返回");
		await heir.until(inRoom + " && !game.online", "成员接手当房主", 90_000);
		for (const p of rest) await p.until(inRoom + " && game.online", p.name + "跟过来", 90_000);
		result.接手后房间号不变 = (await roomOf(heir)) === room;
		result.沿用人数设置 = (await heir.run("return game.connectPlayers.length")) === 4;
		result.原房主回到大厅 = await host.until("game.onlinehall && ui.rooms && !game.connectPlayers", "原房主在大厅", 60_000).then(() => true, () => false);
		log("成员接手，开第三局");
		result.第三局开起来了 = (await start(heir, rest)) >= members.length;
	} else if (scenario === "menu") {
		const SORT = "img[src*=zhengli], .lbtn-paixu, .lbtn-paixu1, .anniubutton:nth-child(3)";
		const LEAVE = ".LK, .tuichu, .controls[style*=button_tc], .controls[style*=likai]", GIVEUP = ".TX, .touxiang";
		/** 用真实鼠标点击；元素被别的东西挡住时点不到，和玩家的情况一样 */
		const click = async (p, selector) => {
			let at = null;
			for (let i = 0; i < 60 && !at; i++) {
				await sleep(250);
				at = JSON.parse(await p.run(`const r = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length)?.getBoundingClientRect(); return JSON.stringify(r ? [r.x + r.width / 2, r.y + r.height / 2] : null)`));
			}
			if (!at) throw new Error(`${p.name}没有出现 ${selector}`);
			for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await p.page.send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
			await sleep(250);
		};
		/** 手牌少于 4 张时按钮不显示，由房主补牌，免得靠运气等 */
		const refill = async p => {
			await host.run(`const t = ${p === host ? "game.me" : `lib.playerOL["${seat}"]`}; const n = 6 - t.countCards("h"); if (n > 0) t.directgain(get.cards(n))`);
			await p.until("game.me.getCards('hs').length >= 4", p.name + "手牌够 4 张", 15_000);
		};
		const answerBox = async (p, label) => p.run(`[...document.querySelectorAll("#lbtn-ask button")].find(b => b.textContent === "${label}").click()`);
		const boxText = p => p.run("return document.querySelector('#lbtn-ask')?.textContent ?? ''");
		const hand = "[...game.me.node.handcards1.childNodes].map(c => [c.cardid, c.name])";
		result.大厅里没有按钮 = lobbyClean;
		for (const p of [host, member]) {
			const key = p === host ? "房主" : "成员";
			await refill(p);
			await sleep(1100); // 按钮每秒检查一次张数
			if (args.out) await p.page.screenshot(path.join(out, `菜单-${args.style ?? "on"}${args.phone ? "-手机" : ""}-${key}.png`));
			// 牌局在跑，手牌随时会变，所以多试几次，只看张数没变的那次
			let sorted = null;
			for (let i = 0; i < 12 && sorted === null; i++) {
				await refill(p);
				const before = JSON.parse(await p.run(`const box = game.me.node.handcards1; [...box.childNodes].sort(() => Math.random() - 0.5).forEach(c => box.append(c)); return JSON.stringify(${hand})`));
				await click(p, SORT);
				const after = JSON.parse(await p.run(`return JSON.stringify(${hand})`));
				const ids = list => list.map(c => c[0]).sort().join();
				if (ids(before) !== ids(after) || after.length < 3) continue;
				const names = after.map(c => c[1]);
				sorted = names.every((n, k) => names.indexOf(n) === k || names[k - 1] === n);
				if (!sorted) log(key, "整理后", names.join(" "));
			}
			result[key + "整理手牌"] = sorted === true;
			await click(p, MENU);
			if (args.out) await sleep(400), await p.page.screenshot(path.join(out, `菜单打开-${args.style ?? "on"}${args.phone ? "-手机" : ""}-${key}.png`));
			if (await p.run(`return !!document.querySelector("${GIVEUP}")`)) {
				await click(p, GIVEUP);
				result[key + "不能随便投降"] = /现在还不能投降/.test(await boxText(p)) && !(await p.run("return !!_status.over"));
				await answerBox(p, "知道了");
				await sleep(600);
				await click(p, MENU);
			}
			await click(p, LEAVE);
			const text = await boxText(p);
			result[key + "离开前先确认"] = (p === host ? /你是房主/ : /由电脑代打/).test(text);
			if (args.out && p === member) await p.page.screenshot(path.join(out, `离开确认-${args.style ?? "on"}.png`));
			await answerBox(p, "取消");
			await sleep(600);
		}
		result.牌堆张数一致 = await (async () => {
			for (let i = 0; i < 40; i++) {
				const [a, b] = await Promise.all([host, member].map(p => p.run("const n = document.querySelector('.cardRoundNumber > .cardPileNumber'); return parseInt(n?.textContent) + '|' + n?.nextSibling?.textContent")));
				if (a === b && /[1-9]/.test(a)) return log("牌堆", a), true;
				await sleep(150);
			}
			return false;
		})();
		result.同步 = await compare();
		result.未重载 = reloaded().every(n => n === 0);
		if (await member.run("return !_status.over && !game.me.isDead()")) {
			// 引擎开放投降之后，菜单里的投降要真的有效，而且不影响别人继续
			await host.run(`lib.playerOL["${seat}"].showGiveup()`);
			await member.until("ui.giveup?.isConnected", "开放投降");
			await click(member, MENU);
			if (await member.run(`return !!document.querySelector("${GIVEUP}")`)) {
				await click(member, GIVEUP);
				result.投降前先确认 = /确定投降/.test(await boxText(member));
				await answerBox(member, "投降");
				await host.until(`lib.playerOL["${seat}"].isDead() || _status.over`, "投降生效", 30_000);
				result.投降由房主结算 = await host.run(`return lib.playerOL["${seat}"].isDead()`);
				await sleep(600);
				await click(member, MENU);
			}
			await click(member, LEAVE);
			if (await boxText(member)) await answerBox(member, "离开");
			await member.until("lib.config.mode === 'connect' && ui.ipbutton", "离开后回到联机页", 30_000);
			result.房主知道成员离开 = await host.until(`lib.playerOL["${seat}"].ws.closed`, "房主收到离开", 10_000).then(() => true, () => false);
			result.离开后不留按钮 = !(await member.run(`return !!document.querySelector("${MENU}")`));
			// 房主投降走的是本机流程，和成员不同
			if (await host.run(`return !_status.over && !game.me.isDead() && !!ui.auto`)) {
				await host.run("game.me.showGiveup()");
				await click(host, MENU);
				if (await host.run(`return !!document.querySelector("${GIVEUP}")`)) {
					await click(host, GIVEUP);
					await answerBox(host, "投降");
					result.房主投降 = await host.until("game.me.isDead()", "房主投降生效", 20_000).then(() => true, () => false);
				}
			}
		} else log("成员已阵亡，跳过投降和离开");
	} else {
		// 技能武将标记由房主广播，每位玩家都要看得到
		await host.run(`game.players[1].markSkillCharacter("__test", "caocao", "测试", "内容")`);
		if (args.skill) await host.run(`
			const { Player } = lib.element, { chooseToCompare } = Player.prototype;
			// 拼点照常进行，只把结果改成赢
			Player.prototype.chooseToCompare = function () { const next = chooseToCompare.apply(this, arguments), { forResult } = next; next.forResult = async function () { return { ...(await forResult.call(this)), bool: true, winner: next.player }; }; return next; };
			for (const p of game.players) p.addSkill("${args.skill}");
		`);
		await sleep(1000);
		result.标记同步 = (await Promise.all(everyone.map(p => p.run("return game.players.some(p => p.marks?.__test)")))).every(Boolean);
		// 牌局可能提前打完。引擎会在终局 15 秒后刷新房主页面，所以要马上检查
		for (const end = Date.now() + Number(args.seconds ?? 25) * 1000; Date.now() < end && !(await host.run("return !!_status.over")); ) await sleep(1000);
		result.同步 = await compare();
		result.未重载 = reloaded().every(n => n === 0);
		if (args.skill) {
			const used = JSON.parse(await host.run(`const n = {}; for (const e of game.getAllGlobalHistory("everything", e => e.name === "${args.skill}")) { const k = e.player === game.me ? "房主" : e.player.isOnline2() ? "成员" : "电脑"; n[k] = (n[k] ?? 0) + 1; if (!e.finished) n.没做完 = (n.没做完 ?? 0) + 1; } return JSON.stringify(n)`));
			log(args.skill, "发动次数", JSON.stringify(used));
			result.技能都做完 = Object.keys(used).length > 0 && !used.没做完;
		}
		// 终局：每位玩家都要看到结算面板
		await host.run("game.resume2(); setTimeout(() => game.over(true), 0)");
		await sleep(2500);
		result.都看到结算 = (await Promise.all(everyone.map(p => p.run("return !!_status.over && [...document.querySelectorAll('.dialog')].some(d => /战斗(胜利|失败)|伤害/.test(d.textContent))")))).every(Boolean);
		if (args.out) for (const p of everyone) await p.page.screenshot(path.join(out, `终局-${p.name}.png`));
		log("回合数", await host.run("return game.phaseNumber"), "");
		let once = 0, each = 0, casts = 0;
		for (const text of host.sent) {
			const bytes = Buffer.byteLength(text), p = JSON.parse(text).p;
			once += bytes;
			const m = p?.startsWith('["server","cast"') ? JSON.parse(p) : null;
			if (m) casts++;
			each += m ? m[2].reduce((n, id) => n + Buffer.byteLength(JSON.stringify({ t: "msg", seq: 10000, ack: 100, p: JSON.stringify(["server", "send", id, m[3]]) })), 0) : bytes;
		}
		const kb = n => (n / 1024).toFixed(0) + " KB";
		// --trace 文件：把广播内容录下来，供压测使用
		if (args.trace) fs.writeFileSync(args.trace, zlib.gzipSync(JSON.stringify(host.sent.map(t => JSON.parse(t).p).filter(p => p?.startsWith('["server","cast"')).map(p => JSON.parse(p)[3])), { level: 9 }));
		log(`房主上传：逐人发送 ${kb(each)} → 合并广播 ${kb(once)} → 加压缩后实际 ${kb(host.site.traffic.up)}（${casts} 次广播，${members.length} 位接收者）`);
	}
	const errors = everyone.flatMap(p => p.page.errors.filter(e => !/play\(\)|骨骼没有加载|特效未加载|播放组件不足|WebSocket connection|Failed to load|ERR_/.test(e)));
	// 武将技能代码本身也有引用私有变量的（引擎发过来执行时报错），与界面和网络无关，只列出不算失败
	const skill = errors.filter(e => /<anonymous>/.test(e) && /\/noname\/ai\/|\/element\/content\.js/.test(e) && !/十周年|%E5%8D%81/.test(e));
	for (const e of new Set(skill)) log("武将技能自身的报错：", e.slice(0, 200)), errors.splice(errors.indexOf(e), errors.filter(x => x === e).length);
	// 联机时引擎捕获技能报错后会重跑同一步，连带报一条“步骤不存在”。只有确实先有技能报错才放过
	if (skill.length) for (let i = errors.length - 1; i >= 0; i--) if (/apply was called on undefined/.test(errors[i]) && /ArrayCompiler/.test(errors[i])) log("上述报错的连带错误"), errors.splice(i, 1);
	// 重载后会再次出现联机页的报错；按钮模块加载失败不能放过
	for (let i = errors.length - 1; i >= 0; i--) if (everyone.some(p => p.early.includes(errors[i])) && !/模块加载失败/.test(errors[i])) errors.splice(i, 1);
	errors.push(...new Set(everyone.flatMap(p => p.early).filter(e => /模块加载失败/.test(e))));
	result.页面报错 = errors.length;
	reloaded().forEach((n, i) => n && !/^(grace|timeout|again)/.test(scenario) && log(`${everyone[i].name} 重载了 ${n} 次；弹窗：`, everyone[i].page.dialogs.slice(-3).map(d => d.slice(0, 120)).join(" / "), "｜经过：", everyone[i].ended.slice(-12).join("\n      ")));
	const early = new Set(everyone.flatMap(p => p.early).map(e => e.split("\n")[0]));
	if (early.size) log("进大厅前：", [...early].join(" / ").slice(0, 300));
	for (const e of new Set(errors)) log("报错", e.slice(0, 900));
	const bad = errors.length > 0 || Object.values(result).includes(false);
	log(bad ? "✖" : "✔", scenario, JSON.stringify(result));
	await finish(bad);
} catch (e) {
	log("✖", scenario, e.message);
	for (const p of everyone) log(p.name, [...new Set(p.page.errors)].slice(-4).map(x => x.slice(0, 300)));
	await finish(true);
}
