// 皮肤对照：六套皮肤各停在同一局面，比较截图像素，并逐个元素比较最终生效的样式。
// 用法：node run.mjs --a old --b new --out 目录
//   --phone 1 用手机布局和尺寸；--style on 只测一套皮肤；--verbose 1 列出差异
//   环境与 parity/run.mjs 相同。只截图不比较时，两边写成一样即可。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map(s => s.trim().split(/\s+/)));
const repo = path.resolve(import.meta.dirname, "../../..");
const media = process.env.GAME_DIR ?? "D:/claude/noname";
const out = path.resolve(args.out ?? path.join(os.tmpdir(), "noname-visual"));
const environments = {
	new: { code: path.join(repo, "noname") },
	old: { code: media, overlay: false },
};
const names = [args.a ?? "old", args.b ?? "new"];
/** 设置值 → 中文名 */
const STYLES = { on: "十周年", off: "手杀", othersOff: "新杀", onlineUI: "online", babysha: "欢乐三国杀", codename: "名将杀" };
const styles = args.style ? [args.style] : Object.keys(STYLES);
/** 两边必须处在完全相同的牌局才可比。原版的缺陷会让部分种子走向不同，所以给出几个候选，用第一个对得上的 */
const seeds = (args.seeds ?? args.seed ?? "10,3,5,6,7,8,9,11,12,13,14,15,16,17").split(",").map(Number);
const injectFor = seed => fs
	.readFileSync(path.join(import.meta.dirname, "../parity/inject.js"), "utf8")
	.replaceAll("__SEED__", seed)
	.replaceAll("__SPEED__", 40)
	.replace("body{display:none!important}", "")
	.replace("record.phases++;", "if (++record.phases === 6) game.pause2();")
	// 界面随机数也固定，头像框、开场提示等才会两边相同
	.replace("if (!rules) return original();", "if (!rules) return (window.__pre ??= makeRandom(7))();");
fs.mkdirSync(out, { recursive: true });

/** 收集所有元素的最终样式。元素用它在页面里的位置标识。 */
const collect = `(() => {
	const skip = /^(perspective-origin|transform-origin|block-size|inline-size|-webkit-)/, result = {};
	const text = (el, pseudo) => { const s = getComputedStyle(el, pseudo); if (pseudo && s.content === "none") return ""; return [...s].filter(p => !skip.test(p)).sort().map(p => p + ":" + s.getPropertyValue(p).trim()).join(";").replace(/http:\\/\\/127\\.0\\.0\\.1:\\d+/g, "").replace(/[?&][vt]=[^"')]*/g, ""); };
	const walk = (el, at) => {
		if (["SCRIPT", "STYLE", "LINK", "CANVAS", "IFRAME"].includes(el.tagName)) return;
		result[at + "." + [...el.classList].sort().join(".")] = [text(el), text(el, "::before"), text(el, "::after")].join("|");
		[...el.children].forEach((c, i) => walk(c, at + ">" + i));
	};
	walk(document.body, "body");
	return result;
})()`;

async function capture(name, style, i, seed) {
	const site = await createSite({ ...environments[name], media });
	const page = await launch(args.phone ? { width: 844, height: 390, mobile: true } : {});
	try {
		await prepare(page, site.url, { mode: "identity", modeConfig: { identity: { player_number: "8", identity_mode: "normal" } }, config: { extension_十周年UI_newDecadeStyle: style, extension_十周年UI_shiliyouhua: false, low_performance: true, ...(args.phone && { phonelayout: true, touchscreen: true, totouched: true }) } });
		await page.preload(injectFor(seed));
		await page.goto(`${site.url}/?play=1`);
		// 停在第 6 个回合开始时：场上已有装备、判定牌和标记
		await page.until("window.__parity?.phases >= 6", "对局推进", 60_000);
		await new Promise(r => setTimeout(r, 1500));
		await page.run(`
			document.querySelectorAll("canvas").forEach(c => (c.style.visibility = "hidden"));
			// 对局计时会走，统一成固定文字
			for (const e of document.querySelectorAll("*")) if (!e.children.length && /^\\s*\\d{1,2}:\\d{2}(:\\d{2})?\\s*$/.test(e.textContent)) e.textContent = "00:00";
			document.querySelectorAll(".popup, .damage, .thrown, #system .time").forEach(e => e.remove());
			await Promise.all([...document.images].filter(i => !i.complete).map(i => new Promise(r => { i.onload = i.onerror = r; })));
			await document.fonts.ready;
		`);
		await new Promise(r => setTimeout(r, 800));
		// 循环动画停在第一帧，两边才可比
		await page.run("document.getAnimations().forEach(a => { a.pause(); a.currentTime = 0; })");
		await new Promise(r => setTimeout(r, 200));
		const name2 = `${STYLES[style]}${args.phone ? "-手机" : ""}`;
		const file = path.join(out, `${name2}-${i ? "现" : "原"}.png`);
		await page.screenshot(file);
		const styles = async () => JSON.parse((await page.send("Runtime.evaluate", { expression: `JSON.stringify(${collect})`, returnByValue: true })).result.value);
		const computed = await styles();
		// 第二个场景：打开一名角色的详情面板
		await page.run(`
			// 电脑玩家的昵称是界面随机起的，取名时机不固定，长短会影响面板里的宽度
			for (const p of [...game.players, ...game.dead]) p.nickname = "玩家";
			const target = game.players.find(p => p !== game.me);
			// 已暂停时面板不会打开，所以换一种方式让牌局停住：普通暂停，并且不再恢复
			game.pause();
			game.resume = () => {};
			_status.paused2 = false;
			await new Promise(r => setTimeout(r, 700));
			document.querySelectorAll(".popup, .damage, .thrown").forEach(e => e.remove());
			target.dispatchEvent(new MouseEvent(lib.config.touchscreen ? "touchend" : "contextmenu", { bubbles: true, cancelable: true }));
			await new Promise(r => setTimeout(r, 400));
			// 手机布局不响应上面的事件，改从引擎入口打开
			if (!document.querySelector(".popup-container, .popped")) ui.click.intro.call(target, { clientX: 400, clientY: 200, stopPropagation() {}, preventDefault() {} });
			_status.paused2 = true;
			await new Promise(r => setTimeout(r, 900));
			// 回合倒计时条按真实时间走，座次文字随它显示或隐藏，不参与比较
			document.querySelectorAll(".timePhase, .player > .seat").forEach(e => e.remove());
			document.getAnimations().forEach(a => { try { if (a instanceof CSSTransition || Number.isFinite(a.effect.getComputedTiming().endTime)) a.finish(); else { a.pause(); a.currentTime = 0; } } catch {} });
			await new Promise(r => setTimeout(r, 300));
		`).catch(e => page.errors.push("面板：" + e.message));
		const panel = await page.run(`return [...document.querySelectorAll(".popup-container, .popped")].flatMap(e => [e, ...e.children]).some(e => { const r = e.getBoundingClientRect(); if (r.width < 200 || r.height < 150 || e.classList.contains("hidden") || !e.textContent.trim()) return false; for (let n = e; n && n !== document.body; n = n.parentElement) if (Number(getComputedStyle(n).opacity) < 0.9 || getComputedStyle(n).visibility === "hidden") return false; return true; })`);
		await page.screenshot(path.join(out, `${name2}-面板-${i ? "现" : "原"}.png`));
		for (const [k, v] of Object.entries(await styles())) computed["面板 " + k] = v;
		return { panel, file, computed, errors: page.errors.filter(e => !/play\(\)|骨骼没有加载|特效未加载|播放组件不足/.test(e)), log: JSON.parse(await page.run("return JSON.stringify(__parity.log)")) };
	} finally {
		await page.close();
		site.close();
	}
}

/** 用浏览器自己解码并比较两张图，返回不同像素的比例，并输出标红的差异图 */
async function comparePixels(page, a, b, file) {
	const url = f => `data:image/png;base64,${fs.readFileSync(f).toString("base64")}`;
	const { result } = await page.send("Runtime.evaluate", {
		awaitPromise: true,
		returnByValue: true,
		expression: `(async () => {
			const load = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
			const [a, b] = await Promise.all([load(${JSON.stringify(url(a))}), load(${JSON.stringify(url(b))})]);
			const data = i => { const c = Object.assign(document.createElement("canvas"), { width: a.width, height: a.height }), x = c.getContext("2d"); x.drawImage(i, 0, 0); return [c, x, x.getImageData(0, 0, c.width, c.height)]; };
			const [c, x, A] = data(a), [, , B] = data(b);
			let n = 0;
			for (let i = 0; i < A.data.length; i += 4) {
				const d = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2]));
				if (d > 12) n++, (A.data[i] = 255), (A.data[i + 1] = A.data[i + 2] = 0); else for (let k = 0; k < 3; k++) A.data[i + k] = A.data[i + k] * 0.3;
			}
			x.putImageData(A, 0, 0);
			return [n / (A.data.length / 4), n ? c.toDataURL("image/png") : ""];
		})()`,
	});
	const [ratio, diff] = result.value;
	if (diff) fs.writeFileSync(file, Buffer.from(diff.split(",")[1], "base64"));
	return ratio;
}

const shots = {};
let chosen;
for (const seed of seeds) {
	const pair = await Promise.all(names.map((name, i) => capture(name, styles[0], i, seed)));
	if (pair[0].log.join() !== pair[1].log.join()) continue;
	chosen = seed;
	pair.forEach((shot, i) => (shots[styles[0] + i] = shot));
	break;
}
if (!chosen) {
	console.log("没有找到两边牌局相同的种子，无法比较界面");
	process.exit(2);
}
console.log(`使用种子 ${chosen}`);
const jobs = styles.slice(1).flatMap(style => names.map((name, i) => ({ style, name, i })));
await Promise.all(
	Array.from({ length: Math.min(6, jobs.length) }, async () => {
		for (let job; (job = jobs.shift()); ) shots[job.style + job.i] = await capture(job.name, job.style, job.i, chosen);
	})
);
const judge = await launch();
let bad = 0;
const report = [];
for (const style of styles) {
	const [a, b] = [shots[style + 0], shots[style + 1]];
	const ratio = await comparePixels(judge, a.file, b.file, path.join(out, `${STYLES[style]}${args.phone ? "-手机" : ""}-差异.png`));
	const keys = new Set([...Object.keys(a.computed), ...Object.keys(b.computed)]);
	const changed = [];
	for (const key of keys) {
		if (a.computed[key] === b.computed[key]) continue;
		const split = s => new Set((s ?? "（没有这个元素）").split(/[;|]/));
		const [x, y] = [split(a.computed[key]), split(b.computed[key])];
		changed.push({ 元素: key, 原: [...x].filter(p => !y.has(p)).slice(0, 8), 现: [...y].filter(p => !x.has(p)).slice(0, 8) });
	}
	report.push({ style, ratio, elements: keys.size, changed });
	// 手杀皮肤的头像框动画由脚本逐帧切换，停不到同一帧，约有 1% 的像素浮动；样式必须完全相同
	const ok = ratio < 0.015 && !changed.length && a.panel && b.panel;
	if (!ok) bad++;
	console.log(`${ok ? "✔" : "✖"} ${STYLES[style]}：像素差异 ${(ratio * 100).toFixed(3)}%，${keys.size} 个元素中样式不同 ${changed.length}，牌局${a.log.join() === b.log.join() ? "相同" : "不同"}，面板显示 ${a.panel}/${b.panel}，报错 ${a.errors.length}/${b.errors.length}`);
	if (args.verbose) for (const e of new Set(b.errors)) console.log("    报错", e.split("\n").slice(0, 2).join(" ").slice(0, 220));
	if (args.verbose) for (const c of changed.slice(0, changed.length > 200 ? 0 : 6)) console.log("   ", JSON.stringify(c).slice(0, 400));
}
await judge.close();
fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, "\t"));
process.exit(bad ? 1 : 0);
