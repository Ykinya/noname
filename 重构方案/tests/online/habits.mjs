// 玩家改过的设置都要留得住：把设置里的每个开关和下拉都改一遍，重新打开、换一台设备登录后逐项对比。
// 用法：node habits.mjs [截图目录]
import path from "node:path";
import { createAccounts } from "../../online/accounts.ts";
import { launch } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const out = process.argv[2];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a);
const accounts = createAccounts(":memory:");
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR ?? "D:/claude/noname", accounts });
await accounts.createUser("admin", "admin-pass", "admin");
const player = await accounts.createUser("赵子龙", "zilong-pass");
const id = player?.id ?? accounts.findUser("赵子龙").id;

/**
 * 不参加对比的：
 * 只属于这台设备的（触屏、手机布局、缩放），改了会马上重载或换掉整个界面的（主题、布局、皮肤、开发者模式），一次性的按钮
 */
const SKIP = ["touchscreen", "phonelayout", "ui_zoom", "dev", "errstop", "extension_auto_import", "extension_alert", "compatiblemode", "theme", "layout", "extension_十周年UI_newDecadeStyle", "extension_十周年UI_enable", "update_link", "extension_source", "image_background_random"];
const pages = [], result = {};
let bad = 1;
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 150_000).unref();
const open = async () => {
	const page = await launch({ images: !!out });
	pages.push(page);
	page.onDialog = text => /GPL|协议/.test(text); // 其他询问（要不要重启之类）一律不同意
	page.js = async expression => (await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
	page.wait = async (expression, what, ms = 40_000) => {
		for (const end = Date.now() + ms; !(await page.js(`!!(${expression})`).catch(() => false)); await sleep(100)) if (Date.now() > end) throw new Error("等待超时：" + what + " " + (await page.js("location.href + document.body.innerText.slice(0, 200)")));
	};
	/** 从主界面进单机身份局，打开设置 */
	page.enter = async () => {
		await page.goto(site.url);
		if (!page.known) {
			await page.wait("location.pathname === '/login' && document.getElementById('form')", "登录页");
			await sleep(500);
			await page.js(`for (const [k, v] of [["name", "赵子龙"], ["password", "zilong-pass"]]) document.querySelector('form [name="' + k + '"]').value = v; document.getElementById("submit").click()`);
			page.known = true;
		}
		await page.wait("document.querySelector('#noname-home [data-mode=identity]')", "主界面");
		await sleep(300);
		await page.js("document.querySelector('#noname-home [data-mode=identity]').click()");
		await page.until("ui.menuContainer && lib.config.mode === 'identity' && _status.event && document.querySelector('#noname-settings-button') && lib.config.show_sortcard !== undefined", "进入对局", 40_000);
		await sleep(1500);
		await page.run("ui.click.configMenu();");
		await sleep(500);
	};
	return page;
};
/** 每一项：界面上显示的，和引擎里生效的 */
const READ = `
	const found = {};
	for (const n of ui.menuContainer.querySelectorAll(".config")) {
		const c = n._link?.config, key = c?._name;
		if (!key || c.clear || ${JSON.stringify(SKIP)}.includes(key)) continue;
		const toggle = n.classList.contains("toggle"), choice = n._link.choosing ?? n.querySelector(":scope > .menubutton, :scope > div");
		found[key] = { name: c.name, shown: toggle ? n.classList.contains("on") : (choice?.textContent ?? null), value: lib.config[key], toggle };
	}
	// 十周年 UI 的设置在它自己的窗口里
	for (const [k, c] of Object.entries(lib.extensionMenu["extension_十周年UI"])) if (c.init !== undefined && !${JSON.stringify(SKIP)}.includes("extension_十周年UI_" + k)) found["extension_十周年UI_" + k] ??= { name: c.name, value: lib.config["extension_十周年UI_" + k] };
	return found;`;
/** 和十周年 UI 的设置窗口点一下开关做的事一样 */
const FLIP = `const flip = key => { const c = lib.extensionMenu["extension_十周年UI"][key], name = "extension_十周年UI_" + key, value = !(lib.config[name] ?? c.init); game.saveConfig(name, value); if (c.onclick) c.onclick(value); else c.update?.(); };`;
try {
	const first = await open();
	await first.enter();
	const before = await first.run(READ);
	result.没动过时自动确认是关的 = before.auto_confirm.value === false;
	log("共", Object.keys(before).length, "项");
	const failed = await first.run(`
		const failed = [];
		for (const n of [...ui.menuContainer.querySelectorAll(".config")]) {
			const c = n._link?.config, key = c?._name;
			if (!key || c.clear || ${JSON.stringify(SKIP)}.includes(key)) continue;
			// 只对比设置里的通用、外观这些大类和十周年 UI；各模式的规则另有测试
			if (!(key in lib.config) || lib.config.mode_config?.identity?.[key] !== undefined) continue;
			try {
				if (n.classList.contains("toggle")) { _status.clicked = false; n.dispatchEvent(new MouseEvent("click", { bubbles: true })); }
				else if (c.item && typeof c.item === "object" && c.onclick) {
					const other = Object.keys(c.item).find(k => k !== String(lib.config[key]) && !/custom|import|add|del|default|random/.test(k));
					if (other) { c.onclick.call(n, other, n); }
				}
			} catch (e) { failed.push(key + "：" + e.message.slice(0, 80)); }
			await new Promise(r => setTimeout(r, 5));
		}
		${FLIP}
		for (const [k, c] of Object.entries(lib.extensionMenu["extension_十周年UI"]))
			if (typeof c.init === "boolean" && !${JSON.stringify(SKIP)}.includes("extension_十周年UI_" + k)) {
				try { flip(k); } catch (e) { failed.push(k + "：" + e.message.slice(0, 80)); }
			}
		return failed;`, 60_000);
	if (failed.length) log("改的时候出错", failed.join("；"));
	await sleep(1200);
	const changed = await first.run(READ);
	const touched = Object.keys(changed).filter(k => JSON.stringify(changed[k].value) !== JSON.stringify(before[k]?.value));
	log("改动了", touched.length, "项");
	result.大部分都改动了 = touched.length > 100;
	result.自动确认改动了 = touched.includes("auto_confirm");
	await sleep(2500);

	const compare = async (page, what) => {
		const now = await page.run(READ), lost = touched.filter(k => JSON.stringify(now[k]?.value) !== JSON.stringify(changed[k].value));
		for (const k of lost) log(what, "没留住", changed[k].name, k, "改成", JSON.stringify(changed[k].value), "变回", JSON.stringify(now[k]?.value), "存档里", JSON.stringify(accounts.profile(id)[k]));
		const wrong = touched.filter(k => !lost.includes(k) && now[k] && changed[k].toggle && now[k].shown !== !!now[k].value);
		if (wrong.length) log(what, "显示和实际不符", wrong.join());
		result[what + "都还在"] = !lost.length;
	};
	await first.enter();
	await compare(first, "重新打开");
	// 用户报过的：“自动确认”打开后，下次又自己关了
	const press = key => first.run(`const n = [...ui.menuContainer.querySelectorAll(".config.toggle")].find(n => n._link?.config?._name === "${key}"); _status.clicked = false; n.dispatchEvent(new MouseEvent("click", { bubbles: true }));`);
	if ((await first.run("return lib.config.auto_confirm")) !== true) await press("auto_confirm");
	for (let i = 0; i < 2 && (i === 0 || (await first.run("return lib.config.extension_十周年UI_autoSelect")) !== true); i++) await first.run(FLIP + "flip('autoSelect');");
	for (const key of ["extension_十周年UI_autoSelect", "auto_confirm"]) changed[key].value = true;
	result.自动选择不影响自动确认 = await first.run("return lib.config.auto_confirm === true && lib.config.extension_十周年UI_autoSelect === true");
	await sleep(2500);
	// 开几局以后也不能变
	await first.enter();
	await compare(first, "再次打开");
	if (out) await first.screenshot(path.join(out, "习惯.png"));
	const second = await open();
	await second.enter();
	await compare(second, "换设备");
	bad = Object.values(result).includes(false) ? 1 : 0;
} catch (error) {
	console.log(error.message.slice(0, 900));
}
log(bad ? "✖" : "✔", JSON.stringify(result));
await Promise.all(pages.map(p => p.close().catch(() => {})));
site.close();
process.exit(bad);
