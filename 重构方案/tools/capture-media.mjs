// 统计牌局里常用的图片，生成 online/pages/common-media.json（大厅空闲时预先下载，见 online/warm.ts）。
// 打几局自动进行的身份局，至少两局都用到的才算；武将图人人不同，不算在内。
// 用法：GAME_DIR=<完整游戏目录> node capture-media.mjs [局数 3] [每局秒数 35]
import fs from "node:fs";
import path from "node:path";
import { launch, prepare } from "../tests/lib/browser.mjs";
import { createSite } from "../tests/lib/site.mjs";

const [rounds = "3", seconds = "35"] = process.argv.slice(2), media = process.env.GAME_DIR;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../noname"), media });
const one = async () => {
	const page = await launch(), used = new Set();
	await prepare(page, site.url, { mode: "identity", modeConfig: { identity: { player_number: "8" } } });
	await page.send("Network.enable");
	page.onEvent = m => {
		if (m.method !== "Network.requestWillBeSent" || !m.params.request.url.startsWith(site.url)) return;
		const url = new URL(m.params.request.url);
		if (/\.(png|jpe?g|webp)$/i.test(url.pathname)) used.add(decodeURIComponent(url.pathname));
	};
	await page.goto(`${site.url}/?play=1`);
	await page.until("ui.auto && game.players.length > 1", "开局", 30_000);
	await page.run("_status.auto = true; if (_status.imchoosing) { ui.click.auto(); ui.click.auto(); _status.auto = true; }");
	await sleep(Number(seconds) * 1000);
	await page.close();
	return used;
};
const games = await Promise.all(Array.from({ length: Number(rounds) }, one));
const count = new Map();
for (const game of games) for (const url of game) count.set(url, (count.get(url) ?? 0) + 1);
const size = url => fs.statSync(path.join(media, url), { throwIfNoEntry: false })?.size ?? 0;
const list = [...count].filter(([url, n]) => n >= Math.min(2, games.length) && !/^\/image\/(character|background|mode|splash)\//.test(url) && size(url)).map(([url]) => url);
// 小的先下：同样的时间里先准备好更多张。太大的不预取
const chosen = list.filter(url => size(url) < 400 * 1024).sort((a, b) => size(a) - size(b));
fs.writeFileSync(path.resolve(import.meta.dirname, "../online/pages/common-media.json"), JSON.stringify(chosen.map(url => encodeURI(url)), null, "\t") + "\n");
console.log(`${games.map(g => g.size).join("、")} 张，常用 ${chosen.length} 张，原图共 ${(chosen.reduce((n, u) => n + size(u), 0) / 1048576).toFixed(1)} MB`);
site.close();
process.exit(0);
