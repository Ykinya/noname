// 代码缓存（online/sw.ts）：同一版本不再下载代码；换版本后一定用新的；换不成时也能照常进游戏；不绕过登录。
import path from "node:path";
import { createAccounts } from "../../online/accounts.ts";
import { createGateway } from "../../online/gateway.ts";
import { launch } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a);
const accounts = createAccounts(":memory:");
await accounts.createUser("tester", "tester-pass");
const gateway = createGateway({ port: 0 });
let version = "one", broken = false;
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR, gatewayPort: await gateway.start(), accounts, version: () => version, refuse: pathname => broken && pathname === "/online/sw.js" });
const page = await launch({ images: false });
page.onDialog = text => !/邀请链接/.test(text);
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 100_000).unref();
const js = async expression => (await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
const wait = async (expression, what, ms = 30_000) => {
	for (const end = Date.now() + ms; !(await js(`!!(${expression})`).catch(() => false)); await sleep(100)) if (Date.now() > end) throw new Error("等待超时：" + what + " " + (await js("location.href")));
};
const hall = async () => (await page.until("game.onlinehall && ui.rooms", "进大厅", 40_000), sleep(1500));
/** 从服务器取过的代码文件 */
const code = () => site.log.splice(0).filter(p => /\.(js|css|json|skel|atlas)$/.test(p) && !/^\/(online\/sw|preload)\.js/.test(p)); // preload.js 本来就不存在，只在手机应用里有
const caches = () => js("caches.keys().then(k => k.sort().join())");
const reload = () => js("sessionStorage.setItem('noname_online_rejoin', '1'), localStorage.setItem('noname_0.9_directstart', 'true'), setTimeout(() => location.reload(), 0)");
const result = {};
let bad = 1;
try {
	await page.goto(site.url + "/");
	await wait("location.pathname === '/login' && !document.getElementById('submit').disabled", "登录页");
	await js("(document.querySelector('[name=name]').value = 'tester', document.querySelector('[name=password]').value = 'tester-pass', document.getElementById('submit').click())");
	await hall();
	result.第一次下载代码 = code().length;
	result.已经启用 = (await caches()) === "noname-code-one";
	log("第一次");

	await reload();
	await sleep(1500);
	await hall();
	const again = code();
	// 个别文件要到这时才第一次用到，不算
	result.重载不再下载代码 = again.length > 3 ? `还下载了 ${again.length} 个：${again.slice(0, 5)}` : true;
	await page.goto(site.url + "/");
	await hall();
	const second = code().filter(p => !/^\/online\/(start|account-keys|theme)/.test(p));
	result.再次打开不再下载代码 = second.length > 3 ? `还下载了 ${second.length} 个：${second.slice(0, 5)}` : true;
	log("重载和再次打开");

	// 服务器更新了：打完一局重载时就要换成新的，不能新旧混用
	version = "two";
	await reload();
	await sleep(1500);
	await hall();
	result.更新后重新下载 = code().length > 300;
	result.只留新缓存 = (await caches()) === "noname-code-two";
	log("更新");

	// 更新了，但新的缓存程序装不上：停用缓存，照常进游戏，不能卡住也不能用旧代码
	version = "three";
	broken = true;
	await page.goto(site.url + "/");
	await sleep(500);
	await hall();
	result.装不上也能进 = await js("location.search === '?play=1' && !navigator.serviceWorker.controller");
	result.旧的已停用 = await js("navigator.serviceWorker.getRegistrations().then(r => r.length === 0)");
	broken = false;
	log("装不上");

	await page.goto(site.url + "/");
	await sleep(500);
	await hall();
	result.恢复后重新启用 = (await caches()).includes("noname-code-three");
	await js("fetch('/account/logout', { method: 'POST', headers: { 'X-Noname': '1' }, body: '{}' }).then(() => location.href = '/')");
	await wait("location.pathname === '/login'", "退出后回到登录页");
	result.退出后要登录 = true;
	result.页面报错 = page.errors.filter(e => !/Spine/.test(e)).length;
	page.errors.slice(0, 4).forEach(e => log("报错", e.slice(0, 250)));
	bad = Object.values(result).some(v => v === false || typeof v === "string") || result.页面报错 ? 1 : 0;
} catch (error) {
	console.log(error.message);
}
log(bad ? "✖" : "✔", JSON.stringify(result));
await page.close();
site.close();
await gateway.stop();
process.exit(bad);
