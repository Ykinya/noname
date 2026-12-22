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
	result.扩展已启用 = await evaluate("!!window.decadeUI");

	await evaluate(`localStorage.setItem("noname_boot_pending", "1")`);
	await page.goto(`${site.url}/start`);
	await wait(`document.querySelectorAll("button").length === 2`, "出现选择");
	result.选项 = await evaluate(`[...document.querySelectorAll("button")].map(b => b.textContent).join(" / ")`);
	await evaluate(`[...document.querySelectorAll("button")].find(b => /安全模式/.test(b.textContent)).click()`);
	await wait(IN_GAME, "安全模式进入");
	await sleep(1500);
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
