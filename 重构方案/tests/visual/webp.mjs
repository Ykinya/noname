// 武将图 WebP 验证：真实开一局，确认武将图以 WebP 送达并正常显示，不支持的请求仍得到原图；再抽查全部转换结果能否解码、尺寸是否一致。
// 用法：node webp.mjs <WebP 目录> [--out 截图]
import fs from "node:fs";
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const webp = path.resolve(process.argv[2]);
const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;
const media = process.env.GAME_DIR ?? "D:/claude/noname";
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media, webp });
const page = await launch();
const types = { "image/webp": 0, "image/jpeg": 0 };
await page.send("Network.enable");
page.onEvent = m => {
	if (m.method === "Network.responseReceived" && /\/image\/(character|mode)\/.*\.jpg/.test(m.params.response.url)) types[m.params.response.mimeType]++;
};
const result = {};
try {
	await prepare(page, site.url, { mode: "identity", modeConfig: { identity: { player_number: "8" } } });
	await page.goto(`${site.url}/?play=1`);
	await page.until("_status.imchoosing", "开局", 30_000);
	await page.run("_status.auto = true; ui.click.auto(); if (!_status.auto) ui.click.auto();");
	await page.until("game.players.length === 8 && game.players.every(p => p.name1) && game.phaseNumber > 1", "对局进行", 60_000);
	await new Promise(r => setTimeout(r, 1500));
	if (out) await page.screenshot(out);
	result.对局中收到的武将图 = { ...types };
	result.本次节省 = `${(site.stats.replaced / 1e6).toFixed(1)} MB → ${(site.stats.webp / 1e6).toFixed(1)} MB`;
	// 逐张解码，与原图比尺寸。每 25 张取 1 张，另加体积最大的 20 张
	const files = fs.readdirSync(path.join(webp, "image/character")).filter(f => f.endsWith(".webp"));
	const size = f => fs.statSync(path.join(webp, "image/character", f)).size;
	const chosen = [...new Set([...files.filter((_, i) => i % 25 === 0), ...files.toSorted((a, b) => size(b) - size(a)).slice(0, 20)])].map(f => `/image/character/${f.slice(0, -5)}`);
	const bad = JSON.parse(await page.run(`
		const read = async (url, accept) => { const r = await fetch(url, { headers: { Accept: accept }, cache: "no-store" }); const b = await createImageBitmap(await r.blob()); return [r.headers.get("content-type"), b.width, b.height]; };
		const bad = [];
		for (const url of ${JSON.stringify(chosen)}) {
			const [a, b] = await Promise.all([read(encodeURI(url), "image/webp,*/*"), read(encodeURI(url), "image/jpeg")]);
			if (a[0] !== "image/webp" || b[0] !== "image/jpeg" || a[1] !== b[1] || a[2] !== b[2]) bad.push([url, a, b]);
		}
		return JSON.stringify(bad);`, 90_000));
	result.抽查 = `${chosen.length} 张，异常 ${bad.length} 张`;
	if (bad.length) console.log(bad.slice(0, 5));
	result.通过 = types["image/webp"] > 8 && !bad.length;
} catch (e) {
	console.log(e.message);
	result.通过 = false;
}
console.log(result.通过 ? "✔" : "✖", JSON.stringify(result));
await page.close();
site.close();
process.exit(result.通过 ? 0 : 1);
