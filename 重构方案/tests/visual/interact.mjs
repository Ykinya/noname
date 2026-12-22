// 模拟真人操作：用真实鼠标点击选将、出牌、选目标、点技能按钮、开菜单和武将面板，六套皮肤各玩一段，收集报错。
// 用法：node interact.mjs [--a old] [--seconds 25] [--style on]   不给 --a 时只测当前代码
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map(s => s.trim().split(/\s+/)));
const media = process.env.GAME_DIR ?? "D:/claude/noname";
const environments = { new: { code: path.resolve(import.meta.dirname, "../../../noname") }, old: { code: media, overlay: false } };
const styles = args.style ? [args.style] : ["on", "off", "othersOff", "onlineUI", "babysha", "codename"];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 找一个现在该点的东西，返回种类和屏幕坐标。只点真正露在最上层的元素 */
const choose = `
	// 一阵子没进展就像真人一样换个做法：随便挑一种能点的，或点空白处关掉打开的窗口
	const shuffle = window.__idle;
	const visible = e => { const r = e.getBoundingClientRect(); if (r.width < 4 || r.height < 4) return null; const x = r.left + Math.min(r.width / 2, 40), y = r.top + r.height / 2; if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return null; const top = document.elementFromPoint(x, y); return top && (e.contains(top) || top.contains(e)) ? [x, y] : null; };
	const pick = (kind, list) => { for (const e of [...list].sort(() => Math.random() - 0.5)) { const at = visible(e); if (at) return [kind, ...at]; } };
	const q = s => document.querySelectorAll(s);
	const confirmButtons = [...q(".control > div, .confirm > div, .control")].filter(e => /^(确定|开始|OK)$/.test(e.textContent.trim()) && !e.closest(".disabled, .hidden"));
	const enough = _status.event?.name && ui.confirm && /o/.test(ui.confirm.str ?? "");
	if (shuffle) {
		const options = [pick("技能按钮", q(".enable-skill.usable, .skillitem.usable")), pick("选将或选项", q(".dialog .button.selectable:not(.selected)")), pick("目标", q(".player.selectable:not(.selected)")), pick("手牌", q("#me .card.selectable:not(.selected)")), pick("控制", [...q(".control > div, .confirm > div")].filter(e => !/托管|重来|退出|记录/.test(e.textContent))), ["空白", 640, 300]].filter(Boolean);
		return JSON.stringify(options[Math.floor(Math.random() * options.length)]);
	}
	return JSON.stringify(
		(enough && pick("确定", confirmButtons)) ||
		(Math.random() < 0.35 && pick("技能按钮", q(".enable-skill.usable, .skillitem.usable, .xiandingji.usable, .skill-control .usable, .skill-controlzuoshou .usable"))) ||
		pick("选将或选项", q(".dialog .button.selectable:not(.selected)")) ||
		pick("目标", q(".player.selectable:not(.selected)")) ||
		pick("手牌", q("#me .card.selectable:not(.selected), .handcards .card.selectable:not(.selected)")) ||
		pick("控制", [...q(".control > div")].filter(e => !e.closest(".hidden") && !/托管|重来|退出|记录/.test(e.textContent))) || null);`;

async function play(name, style) {
	const site = await createSite({ ...environments[name], media });
	const page = await launch({ images: false });
	const counts = {};
	const click = async (x, y, button = "left") => {
		for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : button, clickCount: type === "mouseMoved" ? 0 : 1 });
	};
	try {
		await prepare(page, site.url, { mode: "identity", modeConfig: { identity: { player_number: "5" } }, config: { extension_十周年UI_newDecadeStyle: style } });
		await page.goto(`${site.url}/?play=1`);
		await page.until("_status.imchoosing", "开局", 40_000);
		page.errors.length = 0;
		let panels = 0, since = Date.now(), last = "", stuck;
		for (const end = Date.now() + Number(args.seconds ?? 25) * 1000; Date.now() < end; ) {
			const step = await page.run(`window.__idle = ${Date.now() - since > 5000}; if (_status.over) return 'over';` + choose).catch(() => null);
			if (step === "over") break;
			if (step && step !== "null") {
				const [kind, x, y] = JSON.parse(step);
				await click(x, y);
				counts[kind] = (counts[kind] ?? 0) + 1;
			}
			// 隔一阵打开一次武将面板再关掉
			if (Date.now() > end - 12_000 && panels < 2) {
				const at = JSON.parse(await page.run(`const p = game.players.find(p => p !== game.me); const r = p.getBoundingClientRect(); return JSON.stringify([r.left + r.width / 2, r.top + r.height / 3]);`));
				await click(...at, "right");
				await sleep(700);
				if (await page.run("return !!document.querySelector('.popup-container, .character-dialog, .menu.main.pause, .popup.dialog')")) panels++, (counts.武将面板 = panels);
				await page.run("document.querySelectorAll('.popup-container').forEach(e => e.click()); ui.click.window?.call?.(ui.window, new MouseEvent('click')); game.resume2();").catch(() => {});
			}
			// 换了点法之后 30 秒仍没有任何进展，才算界面卡住，记下现场
			const now = await page.run("return [game.phaseNumber, _status.event?.name, _status.event?.id, ui.cardPile.childNodes.length, game.me.countCards('he')].join()").catch(() => last);
			if (now !== last) (last = now), (since = Date.now());
			else if (!stuck && Date.now() - since > 30_000) {
				stuck = await page.run(`const e = _status.event; return JSON.stringify({ 事件: e.name, 技能: e.skill, 父事件: e.getParent?.()?.name + "/" + (e.getParent?.()?.skill ?? ""), 提示: (e.prompt || ui.dialog?.textContent || "").toString().replace(/<[^>]*>/g, "").slice(0, 80), 已选: [ui.selected.cards.length, ui.selected.targets.length, ui.selected.buttons.length], 需选: [e.selectCard, e.selectTarget, e.selectButton].map(String), 控制: [...document.querySelectorAll(".control > div")].map(x => x.textContent), 可选牌: document.querySelectorAll("#me .card.selectable").length, 可选目标: document.querySelectorAll(".player.selectable").length })`).catch(x => x.message);
				if (args.out) await page.screenshot(path.join(args.out, `卡住-${name}-${style}.png`));
			}
			await sleep(180);
		}
		const progress = await page.run("return game.phaseNumber");
		const errors = [...new Set(page.errors.filter(e => !/play\(\)|骨骼没有加载|特效未加载|播放组件不足|loadSpine|Failed to load/.test(e)).map(e => e.split("\n").slice(0, 3).join(" ").replace(/http:\/\/127\.0\.0\.1:\d+/g, "")))];
		return { name, style, counts, progress, errors, stuck };
	} catch (e) {
		return { name, style, counts, errors: ["测试中断：" + e.message.slice(0, 200)] };
	} finally {
		await page.close();
		site.close();
	}
}

const jobs = styles.flatMap(style => [...new Set([args.a, "new"].filter(Boolean))].map(name => [name, style]));
let bad = 0;
await Promise.all(
	Array.from({ length: 6 }, async () => {
		for (let job; (job = jobs.shift()); ) {
			const r = await play(...job);
			const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
			const ok = !r.errors.length && !r.stuck && total > 10;
			if (!ok && r.name === "new") bad++;
			console.log(`${ok ? "✔" : "✖"} ${r.name} ${r.style}：点击 ${total} 次 ${JSON.stringify(r.counts)}，进行到第 ${r.progress} 回合，报错 ${r.errors.length}`);
			if (r.stuck) console.log("     停在：", r.stuck);
			r.errors.slice(0, 4).forEach(e => console.log("    ", e.slice(0, 330)));
		}
	})
);
process.exit(bad ? 1 : 0);
