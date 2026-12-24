// 记下从打开网站到开局用到的全部代码文件，写入 deploy/pack.json。发布时它们会打成一个压缩包，第一次打开时一次下完。
// 游戏更新或新增启动时要用的文件后重新运行：GAME_DIR=<完整游戏目录> node tools/capture-pack.mjs
import fs from "node:fs";
import path from "node:path";
import { createAccounts } from "../online/accounts.ts";
import { createGateway } from "../online/gateway.ts";
import { launch, prepare } from "../tests/lib/browser.mjs";
import { createSite } from "../tests/lib/site.mjs";

const code = path.resolve(import.meta.dirname, "../../noname"), media = process.env.GAME_DIR;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const used = new Set();
const record = async (options, action) => {
	const site = await createSite({ code, media, refuse: p => p === "/online/sw.js", ...options }), page = await launch({ images: false });
	page.onDialog = text => !/邀请链接/.test(text);
	await action(page, site);
	for (const p of site.log) if (/\.(js|css|json|svg|atlas|skel|txt)$/.test(p) && !/^\/online\/(extensions|common-media)\.json$|^\/(preload|online\/(start|account-keys|sw))\.js$/.test(p) && !site.stats.missing.has(p)) used.add(p);
	await page.close();
	site.close();
};
const accounts = createAccounts(":memory:"), gateway = createGateway({ port: 0 }), gatewayPort = await gateway.start();
await accounts.createUser("tester", "tester-pass");
await Promise.all([
	// 登录后进大厅
	record({ accounts, gatewayPort }, async (page, site) => {
		const token = (await accounts.login("tester", "tester-pass")).token;
		await page.send("Network.enable");
		await page.send("Network.setCookie", { name: "noname_session", value: token, url: site.url });
		await page.goto(site.url + "/");
		await page.until("game.onlinehall && ui.rooms", "大厅", 40_000);
		await sleep(3000);
	}),
	// 打一会儿身份局
	record({}, async (page, site) => {
		await prepare(page, site.url, { mode: "identity" });
		await page.goto(`${site.url}/?play=1`);
		await page.until("ui.auto && game.players.length > 1", "开局", 30_000);
		await page.run("_status.auto = true; if (_status.imchoosing) { ui.click.auto(); ui.click.auto(); _status.auto = true; }");
		await sleep(15_000);
	}),
]);
await gateway.stop();
const list = [...used].sort();
fs.writeFileSync(path.resolve(import.meta.dirname, "../deploy/pack.json"), JSON.stringify(list, null, "\t") + "\n");
console.log(`${list.length} 个文件`);
process.exit(0);
