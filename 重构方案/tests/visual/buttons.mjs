// 各套皮肤的按钮：都换成了新样式、点得到（没被别的东西盖住）、彼此不重叠；手机上够大。
// 用法：node buttons.mjs <皮肤：on|off|othersOff|onlineUI|babysha|codename> <desktop|phone> [截图目录]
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
const shot = name => out && page.screenshot(path.join(out, `${style}-${device}-${name}.png`));
const result = {};
let bad = 1;
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 80_000).unref();

/** 页面里所有看得见的按钮：位置、大小、中心点上实际是谁 */
const inspect = `
	const kinds = {
		操作: "#dui-controls > .control:not(.hidden-control) > div, #control > .control > div",
		工具条: "#system > div > div",
		菜单: "img[src$='CD/button3.png'], img[src*=codecaidan], img[src*=hs_caidan], img[src$='CD/new_button3.png'], img[src$='lbtn/shousha/button.png'], .caidanbutton",
		整理: "img[src*=zhengli], .lbtn-paixu, .lbtn-paixu1, .anniubutton",
		设置: "#noname-settings-button",
		侧边: ":is(.jiluButton_new, .jiluButton_new1, .huanfuButton_new, .huanfuButton_new1, .meiguiButton_new, .meiguiButton_new1, .xiaolianButton_new, .xiaolianButton_new1)",
	};
	const scale = innerWidth / ${size.width}, found = [];
	for (const [kind, selector] of Object.entries(kinds)) for (const node of document.querySelectorAll(selector)) {
		const r = node.getBoundingClientRect(), style = getComputedStyle(node);
		if (r.width < 4 || r.height < 4 || style.visibility === "hidden" || style.display === "none" || !node.checkVisibility({ opacityProperty: true }) || r.bottom <= 0 || r.top >= innerHeight) continue;
		if (kind === "工具条" && lib.config.phonelayout && !node.parentNode.classList.contains("shown")) continue;
		const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
		found.push({ kind, text: (node.textContent.trim() || [node, node.firstElementChild].map(n => n ? getComputedStyle(n, "::after").content.replace(/^none$|"/g, "") : "").join("")).slice(0, 8), x: r.x / scale, y: r.y / scale, w: r.width / scale, h: r.height / scale, reach: node.contains(top) || top?.contains(node) && node.parentNode === top || kind === "菜单" && !!top?.onclick && top.parentNode === node.parentNode, over: top?.id || top?.className || top?.tagName, art: /online\\/art/.test(style.borderImageSource + style.content + style.backgroundImage), off: node.classList.contains("disabled") || style.pointerEvents === "none" });
	}
	return JSON.stringify(found);`;
const problems = [];
const check = async stage => {
	const all = JSON.parse(await page.run(inspect));
	const name = b => `${stage}：${b.text || b.kind}`;
	for (const b of all) {
		if (!b.reach && !b.off) problems.push(`${name(b)} 被 ${b.over} 盖住`);
		if (b.kind === "操作" && !b.text) problems.push(`${stage}：有个操作按钮没有字`);
		if (b.kind === "操作" && !b.art) problems.push(`${name(b)} 还是旧样式`);
		if (mobile && b.kind !== "整理" && Math.min(b.w, b.h) < (b.kind === "操作" ? 34 : 30)) problems.push(`${name(b)} 太小（${b.w.toFixed(0)}×${b.h.toFixed(0)}）`);
		if (b.x < -1 || b.x + b.w > size.width + 1 || b.y + b.h > size.height + 1) problems.push(`${name(b)} 超出屏幕`);
	}
	for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) if (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 3 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 3) problems.push(`${name(a)} 和 ${b.text || b.kind} 重叠`);
	return all;
};
try {
	await prepare(page, site.url, { mode: "identity", config: { extension_十周年UI_newDecadeStyle: style, game_speed: "mid", ...(mobile && { phonelayout: true, touchscreen: true }) }, modeConfig: { identity: { player_number: "4" } } });
	await page.goto(`${site.url}/?play=1`);
	// 对照用：BASELINE=1 去掉新的按钮样式
	if (process.env.BASELINE) await page.until("document.querySelector('link[href$=\"buttons.css\"]')?.remove() === undefined && ui.arena", "去掉样式");
	await page.until("document.querySelectorAll('#dui-controls > .control > div, #control > .control > div').length > 1 && document.querySelector('#noname-settings-button')", "选将", 30_000);
	await sleep(1200);
	const choosing = await check("选将");
	result.选将时的按钮 = choosing.filter(b => b.kind === "操作").map(b => b.text).join(" ");
	await shot("选将");
	// 托管到自己的出牌阶段停下
	await page.run(`
		lib.config.game_speed = "vvfast";
		lib.skill._stop_auto = { trigger: { player: ["phaseZhunbeiBegin", "phaseUseBegin"] }, filter(event, player, name) { if (player === game.me) { player.clearSkills(true); if (name === "phaseUseBegin") { if (_status.auto) ui.click.auto(); window.__mine = true; } } return false; }, content() {} };
		lib.translate._stop_auto = "停";
		game.addGlobalSkill("_stop_auto");
		if (!_status.auto) ui.click.auto();
	`);
	await page.until("window.__mine && _status.event.name === 'chooseToUse' && _status.event.player === game.me && _status.imchoosing", "轮到出牌", 30_000);
	await sleep(1500);
	const playing = await check("出牌");
	result.出牌时的按钮 = playing.filter(b => b.kind === "操作").map(b => b.text).join(" ");
	result.牌局里的按钮 = [...new Set(playing.map(b => b.kind))].join(" ");
	result.有菜单和设置 = ["菜单", "设置"].every(kind => playing.some(b => b.kind === kind));
	await shot("出牌");
	// 选中一张牌后出现“确定”
	await page.run("const c = game.me.getCards('h').find(c => c.classList.contains('selectable')); c && ui.click.card.call(c); game.check();");
	await sleep(500);
	const picked = await check("选牌");
	const confirm = picked.filter(b => b.kind === "操作").map(b => b.text).join(" ");
	result.选牌时的按钮 = confirm;
	if (!/确定/.test(confirm)) problems.push("选牌：没有确定按钮");
	await shot("选牌");
	const menu = await page.run(`const n = document.querySelector("img[src$='CD/button3.png']"); n?.click(); return !!n`);
	if (menu) {
		await sleep(500);
		result.菜单展开 = (await page.run("return [...document.querySelectorAll('.SZ, .LK, .BJ, .TX, .TG')].filter(n => { const r = n.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && n === document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); }).length")) === 5;
		await shot("菜单");
	}
	result.页面报错 = page.errors.filter(e => !/Spine/.test(e)).length;
	result.问题 = problems.length ? [...new Set(problems)].join("；") : 0;
	bad = Object.values(result).includes(false) || result.页面报错 || problems.length ? 1 : 0;
	page.errors.slice(0, 3).forEach(e => console.log("报错", e.slice(0, 250)));
} catch (error) {
	console.log(error.message);
}
console.log(bad ? "✖" : "✔", style, device, JSON.stringify(result));
await page.close();
site.close();
process.exit(bad);
