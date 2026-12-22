// 在运行中的游戏里比对“关闭十周年 UI”和“开启十周年 UI”，列出引擎对象上被新增或替换的每一个成员。
// 用法：node collect.mjs [old|new]，结果写到标准输出（JSON）
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const repo = path.resolve(import.meta.dirname, "../../..");
const media = process.env.GAME_DIR ?? "D:/claude/noname";
const code = process.argv[2] === "old" ? media : path.join(repo, "noname");

const scan = `
	const roots = {
		game, get, ui, "ui.create": ui.create, "ui.click": ui.click, "ui.update": ui.update,
		"lib.init": lib.init, "lib.element.player": lib.element.Player.prototype, "lib.element.card": lib.element.Card.prototype,
		"lib.element.content": lib.element.content, "lib.element.dialog": lib.element.Dialog.prototype, "lib.element.control": lib.element.Control.prototype,
		"lib.element.event": lib.element.GameEvent.prototype, "lib.element.button": lib.element.Button.prototype, "lib.hooks": lib.hooks, "lib.skill": lib.skill, "lib.card": lib.card, lib,
	};
	const text = v => (typeof v === "function" ? Function.prototype.toString.call(v) : Array.isArray(v) ? v.map(text).join("\\n--\\n") : v && typeof v === "object" && !(v instanceof Node) ? Object.keys(v).filter(k => typeof v[k] === "function" || Array.isArray(v[k])).map(k => k + "=" + text(v[k])).join("\\n;;\\n") : typeof v);
	const result = {};
	for (const [name, object] of Object.entries(roots)) {
		if (!object) continue;
		const names = new Set();
		for (let o = object; o && o !== Object.prototype && o !== HTMLDivElement.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o)) Object.getOwnPropertyNames(o).forEach(n => names.add(n));
		for (const n of names) {
			let v;
			try { v = object[n]; } catch { continue; }
			const own = Object.getOwnPropertyDescriptor(object, n);
			if (own?.get) result[name + "." + n] = "getter:" + own.get;
			else if (typeof v === "function" || (Array.isArray(v) && v.some(x => typeof x === "function")) || name === "lib.skill" || name === "lib.card") result[name + "." + n] = text(v);
		}
	}
	return JSON.stringify(result);
`;

const views = await Promise.all(
	[[], ["十周年UI"]].map(async extensions => {
		const site = await createSite({ code, media, extensions, overlay: false });
		const page = await launch({ images: false });
		await prepare(page, site.url, { mode: "identity" });
		await page.goto(`${site.url}/?play=1`);
		await page.until("game.players?.length > 1 && game.players[0].name1 || _status.imchoosing", "开局", 30_000);
		const result = JSON.parse(await page.run(scan));
		await page.close();
		site.close();
		return result;
	})
);
const [base, themed] = views;
const list = Object.keys(themed)
	.filter(key => base[key] !== themed[key])
	.map(key => ({ key, kind: key in base ? "替换" : "新增", size: themed[key].length }));
console.log(JSON.stringify(list, null, "\t"));
process.exit(0);
