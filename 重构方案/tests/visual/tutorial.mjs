// 第一次进游戏：新手向导的“跳过向导”“继续”必须看得见，点了有反应。
// 用法：node tutorial.mjs [--a old] [--out 截图目录]   六套皮肤，桌面和手机布局各一遍
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map(s => s.trim().split(/\s+/)));
const media = process.env.GAME_DIR ?? "D:/claude/noname";
const environment = args.a === "old" ? { code: media, overlay: false } : { code: path.resolve(import.meta.dirname, "../../../noname") };
const jobs = ["on", "off", "othersOff", "onlineUI", "babysha", "codename"].flatMap(style => [false, true].map(phone => [style, phone]));
let bad = 0;

async function check(style, phone) {
	const site = await createSite({ ...environment, media });
	const page = await launch(phone ? { width: 844, height: 390, mobile: true } : {});
	const name = `${style}${phone ? "（手机）" : ""}`;
	try {
		await prepare(page, site.url, { mode: "identity", config: { extension_十周年UI_newDecadeStyle: style, ...(phone && { phonelayout: true }) } });
		await page.run(`await game.promises.saveConfig("new_tutorial", false)`);
		await page.goto(`${site.url}/?play=1`);
		await page.until(`document.querySelector("#arena.only_dialog") && [...document.querySelectorAll(".control")].some(e => /跳过向导/.test(e.textContent))`, "新手向导", 40_000);
		await new Promise(r => setTimeout(r, 1000));
		if (args.out) await page.screenshot(path.join(path.resolve(args.out), `新手向导-${name}.png`));
		// 逐级相乘得到真正的透明度，并确认按钮中心没有被别的东西挡住
		const buttons = JSON.parse(await page.run(`return JSON.stringify([...document.querySelectorAll(".control > div")].filter(e => /跳过向导|继续/.test(e.textContent)).map(e => {
			const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
			let opacity = 1;
			for (let n = e; n && n !== document.body; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
			return { text: e.textContent, x, y, opacity, hit: e.contains(document.elementFromPoint(x, y)) || document.elementFromPoint(x, y)?.contains(e) };
		}))`));
		const visible = buttons.length === 2 && buttons.every(b => b.opacity > 0.9 && b.hit);
		const skip = buttons.find(b => b.text === "跳过向导");
		for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: skip.x, y: skip.y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
		const skipped = await page.until(`!document.querySelector("#arena.only_dialog") && _status.imchoosing`, "进入选将", 15_000).then(() => true, () => false);
		if (!visible || !skipped) bad++;
		console.log(`${visible && skipped ? "✔" : "✖"} ${name}：按钮看得见 ${visible}，点“跳过向导”后进入选将 ${skipped}${visible ? "" : " " + JSON.stringify(buttons)}`);
	} catch (e) {
		bad++;
		console.log(`✖ ${name}：${e.message.slice(0, 300)}`);
	} finally {
		await page.close();
		site.close();
	}
}

await Promise.all(Array.from({ length: 4 }, async () => { for (let job; (job = jobs.shift()); ) await check(...job); }));
process.exit(bad ? 1 : 0);
