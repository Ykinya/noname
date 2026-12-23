// 用真实浏览器打开一次游戏，记下启动时加载了哪些模块，写入 deploy/preload.json，供发布包预加载。
// 游戏更新后重新运行一次：node tools/capture-preload.mjs
import fs from "node:fs";
import path from "node:path";
import { launch, prepare } from "../tests/lib/browser.mjs";
import { createSite } from "../tests/lib/site.mjs";

const site = await createSite({ code: path.resolve(import.meta.dirname, "../../noname"), media: process.env.GAME_DIR ?? "D:/claude/noname" });
const page = await launch({ images: false });
try {
	await prepare(page, site.url, { mode: "identity" });
	const seen = [];
	await page.send("Network.enable");
	page.onEvent = m => {
		if (m.method !== "Network.requestWillBeSent" || m.params.type !== "Script") return;
		const { origin, pathname } = new URL(m.params.request.url);
		if (origin === site.url && pathname.endsWith(".js")) seen.push(decodeURIComponent(pathname));
	};
	await page.goto(`${site.url}/?play=1`);
	await page.until("_status.imchoosing", "开局", 40_000);
	const list = [...new Set(seen)];
	fs.writeFileSync(path.resolve(import.meta.dirname, "../deploy/preload.json"), JSON.stringify(list, null, "\t") + "\n");
	console.log(`记录 ${list.length} 个模块`);
} finally {
	await page.close();
	site.close();
}
