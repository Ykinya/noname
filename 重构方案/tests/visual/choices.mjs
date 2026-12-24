// 单机各模式的“选将数量”：设置页里能调、最多 50；开局后给出的武将数和设置一致，选将框看得全、能滚动。
// 用法：node choices.mjs <模式> [数量] [截图目录]   模式见下面的 MODES
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

/** 模式, 玩法, 预期数量（给出设置的数量，返回 [最少, 最多]） */
const same = n => [n, n];
const MODES = {
	identity: ["identity", { identity_mode: "normal", player_number: "8" }, n => [n, n + 5]],
	// 自己当主公
	lord: ["identity", { identity_mode: "normal", player_number: "5", identity: "zhu" }, n => [Math.min(50, n + 5), Math.min(50, n + 5)]],
	zhong: ["identity", { identity_mode: "zhong" }, n => [n, n + 5]],
	purple: ["identity", { identity_mode: "purple" }, n => [Math.min(n, 12), n + 5]],
	guozhan: ["guozhan", { player_number: "8" }, n => [n - 6, n]], // 双势力武将凑不成对的会去掉
	doudizhu: ["doudizhu", { doudizhu_mode: "normal" }, n => [n, n + 5]],
	huanle: ["doudizhu", { doudizhu_mode: "huanle" }, same],
	binglin: ["doudizhu", { doudizhu_mode: "binglin" }, same],
	two: ["versus", { versus_mode: "two" }, same],
	siguo: ["versus", { versus_mode: "siguo" }, n => [Math.min(n, 20), n + 1]],
	single: ["single", { single_mode: "normal" }, n => [20, n + 3]],
	boss: ["boss", {}, same],
	chess: ["chess", { chess_mode: "combat" }, n => [n, n + 5]],
};
const [name = "identity", wanted = "20", out] = process.argv.slice(2), [mode, config, expected] = MODES[name], count = Number(wanted);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR ?? "D:/claude/noname" });
const page = await launch({ images: !!out, width: 1280, height: 720 });
page.onDialog = () => true;
const result = {};
let bad = 1;
setTimeout(() => (console.log("总时限已到", JSON.stringify(result)), process.exit(1)), 80_000).unref();
try {
	await prepare(page, site.url, { mode: "identity" });
	// 真的在设置页里改：输入一个数，再看有没有存下来
	await page.until("ui.menuContainer && document.querySelector('#noname-settings-button')", "设置按钮", 30_000);
	const saved = JSON.parse(await page.run(`
		ui.click.configMenu(); ui.click.menuTab("开始");
		const rows = [...ui.menuContainer.querySelectorAll(".config")].filter(n => n._link?.config?.mode === "${mode}"), row = name => rows.find(n => n._link.config._name === name);
		const set = (name, value) => { const n = row(name), input = n?.querySelector("input.ng-number"); if (!input) return null; input.value = value; input.dispatchEvent(new Event("change")); return [Number(input.value), lib.config.mode_config["${mode}"][name]]; };
		const top = set("choice_count", "500"), more = row("choice_count").querySelector("[title=增加]").disabled;
		const step = (row("choice_count").querySelector("[title=减少]").click(), Number(row("choice_count").querySelector("input").value));
		return JSON.stringify({ name: row("choice_count").firstChild.textContent, top, more, step, final: set("choice_count", "${count}"), lord: set("choice_lord", "${Math.min(50, count + 5)}"), old: rows.filter(n => /^choice_(zhu|zhong|fan|nei|commoner|num)$/.test(n._link?.config?._name) && getComputedStyle(n).display !== "none").length });`));
	result.设置 = saved.name;
	result.最多50 = saved.top.join() === "50,50" && saved.more && saved.step === 45;
	result.存下来了 = saved.final.join() === `${count},${count}`;
	result.旧的几项不见了 = saved.old === 0;
	await page.run(`await Promise.all(Object.entries(${JSON.stringify({ ...config, change_identity: false })}).map(([k, v]) => game.promises.saveConfig(k, v, "${mode}"))); await game.promises.saveConfig("mode", "${mode}"); await new Promise(r => setTimeout(r, 300));`);
	page.errors.length = 0;
	await page.goto(`${site.url}/?play=1&again=1`);
	// 3v3v2 的主帅要先选势力
	const clicker = setInterval(() => page.run("if (_status.event?.name === 'chooseControl' && _status.event.isMine?.()) ui.controls[0]?.firstChild?.dispatchEvent(new MouseEvent('click'))").catch(() => {}), 1000);
	await page.until(`lib.config.mode === "${mode}" && [...document.querySelectorAll(".dialog .button.character")].filter(n => n.checkVisibility()).length > 3`, "选将框", 35_000).finally(() => clearInterval(clicker));
	await sleep(1500);
	const seen = JSON.parse(await page.run(`
		const all = [...document.querySelectorAll(".dialog .buttons .button.character")].filter(n => n.checkVisibility()), dialog = all[0].closest(".dialog"), area = dialog.querySelector(".content-container") ?? dialog, last = all.at(-1);
		last.scrollIntoView({ block: "nearest" });
		await new Promise(r => setTimeout(r, 250));
		const r = last.getBoundingClientRect(), d = dialog.getBoundingClientRect();
		return JSON.stringify({ count: new Set(all.map(n => n.link)).size, reach: last.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)), inside: d.top >= 0 && d.bottom <= innerHeight + 1, lord: game.me?.identity });`));
	const [least, most] = expected(count);
	result.给了 = `${seen.count}（${seen.lord ?? ""}）`;
	result.数量对 = seen.count >= least && seen.count <= most;
	result.最后一个点得到 = seen.reach;
	if (out) await page.screenshot(path.join(out, `单机-${name}-${count}.png`));
	// 开局后把一张牌拖出手牌区：战棋的界面和别的模式不一样，单独看
	if (mode === "chess") {
		await page.run(`
			lib.config.game_speed = "vvfast";
			// 托管时电脑出牌太快，定时器看不到，所以在出牌阶段开始时停下
			lib.skill._stop_auto = { trigger: { player: "phaseUseBegin" }, filter(event, player) { if (player.side === game.me.side && _status.auto) ui.click.auto(); return false; }, content() {} };
			lib.translate._stop_auto = "停";
			game.addGlobalSkill("_stop_auto");
			if (!_status.auto) ui.click.auto();`);
		await page.until("!_status.auto && _status.event.name === 'chooseToUse' && _status.event.isMine() && _status.imchoosing", "轮到出牌", 30_000);
		await page.run("game.me.directgain([game.createCard('wuzhong')]); delete _status.event._cardChoice; game.uncheck(); game.check(); window.decadeUI?.layout?.updateHand?.();");
		await sleep(700);
		const at = JSON.parse(await page.run("const r = game.me.getCards('h').find(c => c.name === 'wuzhong').getBoundingClientRect(); return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2])"));
		const mouse = (type, dy, buttons) => page.send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1] - dy, button: "left", buttons, clickCount: 1 });
		await mouse("mousePressed", 0, 1);
		for (let i = 1; i <= 10; i++) await mouse("mouseMoved", i * 25, 1);
		if (out) await page.screenshot(path.join(out, "战棋-拖出.png"));
		await mouse("mouseReleased", 250, 0);
		await sleep(1200);
		result.战棋也能拖出使用 = await page.run("return !game.me.getCards('h').some(c => c.name === 'wuzhong')");
	}
	const errors = page.errors.filter(e => !/[sS]pine|特效未加载/.test(e));
	result.页面报错 = errors.length;
	errors.slice(0, 3).forEach(e => console.log("报错", e.slice(0, 400)));
	bad = Object.values(result).includes(false) || errors.length ? 1 : 0;
} catch (error) {
	console.log(error.message.slice(0, 700));
	if (out) await page.screenshot(path.join(out, `单机-${name}-出错.png`)).catch(() => {});
}
console.log(bad ? "✖" : "✔", name, count, JSON.stringify(result));
await page.close();
site.close();
process.exit(bad);
