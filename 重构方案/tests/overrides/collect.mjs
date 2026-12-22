// 在运行中的游戏里比对“关闭十周年 UI”和“开启十周年 UI”，列出引擎对象上被新增或替换的每一个成员。
// 用法：node collect.mjs [old|new]，结果写到标准输出（JSON）
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";
import { scan } from "./scan.mjs";

const repo = path.resolve(import.meta.dirname, "../../..");
const media = process.env.GAME_DIR ?? "D:/claude/noname";
const code = process.argv[2] === "old" ? media : path.join(repo, "noname");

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
