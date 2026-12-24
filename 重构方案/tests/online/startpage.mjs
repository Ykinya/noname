// 起始页：正常打开不打扰；上次没进入游戏时提供安全模式，停用全部扩展后能进入。用法：node startpage.mjs
import path from "node:path";
import { launch } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR ?? "D:/claude/noname" });
const page = await launch({ images: false });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const evaluate = async expression => (await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
const wait = async (expression, what, ms = 25_000) => {
	for (const end = Date.now() + ms; !(await evaluate(`!!(${expression})`).catch(() => false)); await sleep(100)) if (Date.now() > end) throw new Error("等待超时：" + what);
};
const IN_GAME = `location.search === "?play=1" && document.querySelector("#arena, #splash")`;
const result = {};
let bad = 1;
try {
	await page.goto(site.url);
	await wait(IN_GAME, "首次进入");
	await wait(`!localStorage.getItem("noname_boot_pending")`, "进入后清除标记");
	result.首次直接进入 = true;
	const background = () => evaluate("document.querySelector('.background')?.style.backgroundImage ?? ''");
	result.首次进入背景是星梦 = /planetarian_bg/.test(await background());

	// 玩家自己选过背景（包括选回“默认”）以后，再进来不能被改掉
	await wait(`(async () => { const { lib } = await import("/noname.js"); return lib.config.menu_loaded !== undefined || !!lib.configMenu; })()`, "设置可用");
	for (const [choice, expected] of [["taoyuan_bg", /taoyuan_bg/], ["default", /^$|none/]]) {
		await evaluate(`(async () => { const { game } = await import("/noname.js"); await game.promises.saveConfig("image_background", "${choice}"); const { lib } = await import("/noname.js"); lib.init.background(); })()`);
		await sleep(500);
		await page.goto(`${site.url}/start`);
		await sleep(300);
		await wait(IN_GAME, "再次进入");
		await sleep(1000);
		result["保留玩家选的 " + choice] = expected.test(await background());
	}

	// 扩展要进了模式才看得出有没有启用
	const play = async () => {
		await wait("document.querySelector('#noname-home [data-mode=identity]')", "主界面");
		await evaluate("document.querySelector('#noname-home [data-mode=identity]').click()");
		await wait("document.querySelector('#arena .player')", "开局");
		await sleep(1500);
	};
	await play();
	result.扩展已启用 = await evaluate("!!window.decadeUI");

	await evaluate(`localStorage.setItem("noname_boot_pending", "1")`);
	await page.goto(`${site.url}/start`);
	await wait(`document.querySelectorAll("button").length === 2`, "出现选择");
	result.选项 = await evaluate(`[...document.querySelectorAll("button")].map(b => b.textContent).join(" / ")`);
	await evaluate(`[...document.querySelectorAll("button")].find(b => /安全模式/.test(b.textContent)).click()`);
	await wait(IN_GAME, "安全模式进入");
	await play();
	result.扩展已停用 = !(await evaluate("!!window.decadeUI"));
	await wait(`!localStorage.getItem("noname_boot_pending")`, "再次清除标记");
	bad = Object.values(result).includes(false) ? 1 : 0;
} catch (e) {
	console.log(e.message);
}
console.log(bad ? "✖" : "✔", JSON.stringify(result));
await page.close();
site.close();
process.exit(bad);
