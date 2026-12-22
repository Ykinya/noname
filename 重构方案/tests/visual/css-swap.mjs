// 样式等价性检查：同一个页面停在同一画面，把十周年 UI 的样式表整套换成原版，逐个元素比较最终样式。
// 画面和结构完全相同，所以任何差异都只能来自样式表。用法：node css-swap.mjs [--verbose 1]
import fs from "node:fs";
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const verbose = process.argv.includes("--verbose");
const code = path.resolve(import.meta.dirname, "../../../noname");
const media = process.env.GAME_DIR ?? "D:/claude/noname";
const inject = fs
	.readFileSync(path.join(import.meta.dirname, "../parity/inject.js"), "utf8")
	.replaceAll("__SEED__", 10)
	.replaceAll("__SPEED__", 40)
	.replace("body{display:none!important}", "")
	.replace("record.phases++;", "if (++record.phases === 6) game.pause2();");

/** 收集样式；让动画停在起点，过渡直接到终点 */
const collect = `
	await new Promise(r => setTimeout(r, 1200));
	// 换样式表会重新载入字体，等它就绪再量
	await document.fonts.ready;
	await Promise.all([...document.fonts].filter(f => f.status === "loading").map(f => f.loaded.catch(() => {})));
	await new Promise(r => setTimeout(r, 500));
	document.getAnimations().forEach(a => { try { if (a instanceof CSSTransition || Number.isFinite(a.effect.getComputedTiming().endTime)) a.finish(); else { a.pause(); a.currentTime = 0; } } catch {} });
	const result = {};
	const clean = s => s.replace(/http:\\/\\/127\\.0\\.0\\.1:\\d+/g, "").replace(/\\/__old/g, "").replace(/\\?v=[^"')]*/g, "");
	const text = (el, pseudo) => { const s = getComputedStyle(el, pseudo); return pseudo && s.content === "none" ? "" : clean([...s].sort().map(p => p + ":" + s.getPropertyValue(p).trim()).join(";")); };
	const walk = (el, at) => {
		if (["SCRIPT", "STYLE", "LINK", "CANVAS", "IFRAME"].includes(el.tagName)) return;
		result[at + "." + [...el.classList].join(".")] = [text(el), text(el, "::before"), text(el, "::after")];
		[...el.children].forEach((c, i) => walk(c, at + ">" + i));
	};
	walk(document.body, "body");
	return JSON.stringify(result);`;

/** 按原来的顺序，把每张样式表换成原版的对应文件；原版没有的（合并出来的基础文件）直接移除 */
const swap = `
	const links = [...document.querySelectorAll('link[rel="stylesheet"]')].filter(l => decodeURIComponent(l.href).includes("/extension/十周年UI/"));
	const fresh = links.map(link => {
		const url = new URL(link.href);
		if (url.pathname.endsWith("/player-base.css")) return null;
		const next = link.cloneNode();
		next.href = "/__old" + url.pathname;
		return next;
	});
	await Promise.all(fresh.map((next, i) => next && new Promise((ok, no) => { next.onload = ok; next.onerror = () => no(new Error("加载失败 " + next.href)); links[i].after(next); })));
	links.forEach(l => l.remove());
	return links.length;`;

const panel = `
	game.pause();
	game.resume = () => {};
	_status.paused2 = false;
	await new Promise(r => setTimeout(r, 700));
	document.querySelectorAll(".popup, .damage, .thrown").forEach(e => e.remove());
	const target = game.players.find(p => p !== game.me);
	target.dispatchEvent(new MouseEvent(lib.config.touchscreen ? "touchend" : "contextmenu", { bubbles: true, cancelable: true }));
	ui.click.intro.call(target, { clientX: 400, clientY: 200, stopPropagation() {}, preventDefault() {} });
	_status.paused2 = true;
	await new Promise(r => setTimeout(r, 900));
	// 倒计时条和时钟由定时器推动，全部停掉
	for (let i = setTimeout(() => {}, 0); i > 0; i--) clearTimeout(i);`;

async function check(style, phone) {
	const site = await createSite({ code, media });
	const page = await launch(phone ? { width: 844, height: 390, mobile: true } : {});
	try {
		await prepare(page, site.url, { mode: "identity", modeConfig: { identity: { player_number: "8", identity_mode: "normal", double_character: false } }, config: { extension_十周年UI_newDecadeStyle: style, extension_十周年UI_shiliyouhua: false, ...(phone && { phonelayout: true, touchscreen: true, totouched: true }) } });
		await page.preload(inject);
		await page.goto(`${site.url}/?play=1`);
		await page.until("window.__parity?.phases >= 6", "对局推进", 60_000);
		await page.run(panel);
		// 面板已打开，桌面、手牌、装备、面板都在同一画面里
		// 立绘等图片加载好才会设上，等到连续两次取样相同再开始
		let now = JSON.parse(await page.run(collect));
		for (let i = 0; i < 8; i++) {
			const again = JSON.parse(await page.run(collect)), same = JSON.stringify(again) === JSON.stringify(now);
			now = again;
			if (same) break;
		}
		const panelShown = await page.run(`return [...document.querySelectorAll(".popup-container, .popped")].flatMap(e => [e, ...e.children]).some(e => { const r = e.getBoundingClientRect(); if (r.width < 200 || r.height < 150 || e.classList.contains("hidden") || !e.textContent.trim()) return false; for (let n = e; n && n !== document.body; n = n.parentElement) if (Number(getComputedStyle(n).opacity) < 0.9 || getComputedStyle(n).visibility === "hidden") return false; return true; })`);
		const sheets = await page.run(swap);
		const old = JSON.parse(await page.run(collect));
		const changed = Object.keys(now).filter(k => JSON.stringify(now[k]) !== JSON.stringify(old[k]));
		const detail = changed.slice(0, 5).map(k => `${k}\n      ${now[k].flatMap((s, i) => { const [a, b] = [new Set(s.split(";")), new Set((old[k]?.[i] ?? "").split(";"))]; return [...a].filter(x => !b.has(x)).slice(0, 4).map(x => `现 ${x}`).concat([...b].filter(x => !a.has(x)).slice(0, 4).map(x => `原 ${x}`)); }).join("\n      ").slice(0, 700)}`);
		return { panelShown, style, phone, elements: Object.keys(now).length, sheets, changed: changed.length, detail };
	} finally {
		await page.close();
		site.close();
	}
}

const jobs = ["on", "off", "othersOff", "onlineUI", "babysha", "codename"].flatMap(style => [false, true].map(phone => [style, phone]));
let bad = 0;
await Promise.all(
	Array.from({ length: 4 }, async () => {
		for (let job; (job = jobs.shift()); ) {
			const r = await check(...job);
			if (r.changed || !r.panelShown) bad++;
			console.log(`${r.changed || !r.panelShown ? "✖" : "✔"} ${r.style}${r.phone ? "（手机）" : ""}：${r.sheets} 张样式表，${r.elements} 个元素，样式不同 ${r.changed}，面板显示 ${r.panelShown}`);
			if (verbose) r.detail.forEach(d => console.log("   ", d));
		}
	})
);
process.exit(bad ? 1 : 0);
