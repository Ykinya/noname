// 技能栏：主动技是按钮，被动技是文字，锁定技颜色不同；不重叠、不出屏幕、不压住自己的武将和手牌数；主动技点了能用。
// 用法：node skillbar.mjs <皮肤> <desktop|phone> [截图目录]
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const [style = "on", device = "desktop", out] = process.argv.slice(2);
const mobile = device === "phone", size = mobile ? { width: 844, height: 390, mobile } : { width: 1280, height: 720 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR ?? "D:/claude/noname" });
const page = await launch({ images: !!out, ...size });
page.onDialog = () => true;
if (mobile) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
const result = {}, problems = [];
let bad = 1;
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 80_000).unref();
/** 主动：强袭、乱武（限定）；被动：骄恣、无双、马术（锁定），奸雄、英姿 */
const SKILLS = ["qiangxi", "luanwu", "jiaozi", "wushuang", "mashu", "jianxiong", "yingzi"];
try {
	await prepare(page, site.url, { mode: "identity", config: { extension_十周年UI_newDecadeStyle: style, ...(mobile && { phonelayout: true, touchscreen: true }) }, modeConfig: { identity: { player_number: "4" } } });
	await page.goto(`${site.url}/?play=1`);
	await page.until("_status.imchoosing", "选将", 30_000);
	await page.run(`
		lib.config.game_speed = "vvfast";
		window.__skills = ${JSON.stringify(SKILLS)}.filter(s => lib.skill[s]);
		lib.skill._stop_auto = { trigger: { player: ["phaseZhunbeiBegin", "phaseUseBegin"] }, filter(event, player, name) { if (player === game.me) { if (name === "phaseZhunbeiBegin") player.clearSkills(true); else { player.addSkill(window.__skills); if (_status.auto) ui.click.auto(); window.__mine = true; } } return false; }, content() {} };
		lib.translate._stop_auto = "停";
		game.addGlobalSkill("_stop_auto");
		if (!_status.auto) ui.click.auto();
	`);
	await page.until("window.__mine && _status.event.name === 'chooseToUse' && _status.event.player === game.me && _status.imchoosing", "轮到出牌", 30_000);
	await sleep(1800);
	const look = async () => JSON.parse(await page.run(`
		const scale = innerWidth / ${size.width}, bar = ":is(.skill-control, .skill-controlzuoshou, .gskill-control)", list = [];
		for (const n of document.querySelectorAll(bar + " :is(.skillitem, .xiandingji)")) {
			if (!n.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
			const r = n.getBoundingClientRect(), s = getComputedStyle(n), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
			list.push({ id: n.dataset.id, text: n.textContent.trim(), framed: /art\\/button/.test(s.borderImageSource), color: s.color, enable: !!lib.skill[n.dataset.id]?.enable, locked: get.is.locked(n.dataset.id, game.me), usable: n.classList.contains("usable"), x: r.x / scale, y: r.y / scale, w: r.width / scale, h: r.height / scale, reach: n.contains(top), over: top?.className });
		}
		const box = n => { const r = n?.getBoundingClientRect(); return r && { x: r.x / scale, y: r.y / scale, w: r.width / scale, h: r.height / scale }; };
		return JSON.stringify({ list, me: box(game.me), number: box(document.querySelector(".handcardNumber .cardNumber, .handcardNumber1 .cardNumber")) });`));
	const { list, me, number } = await look();
	const cross = (a, b, gap = 2) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > gap && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > gap;
	const mine = list.filter(b => SKILLS.includes(b.id));
	result.主动 = mine.filter(b => b.enable).map(b => b.text).join(" ");
	result.被动 = mine.filter(b => !b.enable).map(b => b.text).join(" ");
	result.主动都是按钮 = mine.filter(b => b.enable).length === 2 && mine.filter(b => b.enable).every(b => b.framed);
	result.被动都是文字 = mine.filter(b => !b.enable).length >= 4 && mine.filter(b => !b.enable).every(b => !b.framed);
	const colors = locked => new Set(mine.filter(b => !b.enable && b.locked === locked && !b.usable).map(b => b.color));
	result.锁定技颜色不同 = ![...colors(true)].some(c => colors(false).has(c)) && colors(true).size > 0;
	for (const [i, a] of list.entries()) {
		if (!a.reach) problems.push(`${a.text} 被 ${a.over} 盖住`);
		if (a.x < 0 || a.x + a.w > size.width || a.y < 0 || a.y + a.h > size.height) problems.push(`${a.text} 超出屏幕`);
		if (me && cross(a, me, 8)) problems.push(`${a.text} 压住自己的武将`);
		if (number && cross(a, number)) problems.push(`${a.text} 压住手牌数`);
		if (a.framed && mobile && a.h < 34) problems.push(`${a.text} 太小 ${a.h.toFixed(0)}`);
		for (const b of list.slice(i + 1)) if (cross(a, b)) problems.push(`${a.text} 和 ${b.text} 重叠`);
	}
	if (out) await page.screenshot(path.join(out, `${style}-${device}.png`));
	// 真的点一下强袭
	const target = mine.find(b => b.id === "qiangxi"), scale = await page.run(`return innerWidth / ${size.width}`);
	const at = { x: (target.x + target.w / 2) * scale, y: (target.y + target.h / 2) * scale };
	if (mobile) for (const type of ["touchStart", "touchEnd"]) await page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchStart" ? [at] : [] });
	else for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
	await sleep(700);
	result.点了能发动 = (await page.run("return _status.event.skill")) === "qiangxi";
	if (out) await page.screenshot(path.join(out, `${style}-${device}-选中.png`));
	const errors = page.errors.filter(e => !/[sS]pine|特效未加载/.test(e));
	result.页面报错 = errors.length;
	errors.slice(0, 3).forEach(e => console.log("报错", e.slice(0, 250)));
	result.问题 = problems.length ? [...new Set(problems)].join("；") : 0;
	bad = Object.values(result).includes(false) || errors.length || problems.length ? 1 : 0;
} catch (error) {
	console.log(error.message.slice(0, 600));
}
console.log(bad ? "✖" : "✔", style, device, JSON.stringify(result));
await page.close();
site.close();
process.exit(bad);
