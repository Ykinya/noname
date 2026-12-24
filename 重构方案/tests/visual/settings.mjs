// 设置界面：右上角按钮、全屏、每个标签和每一类设置都能打开、搜索、改设置真的生效。
// 用法：node settings.mjs <desktop|phone|portrait> [截图目录]
import path from "node:path";
import { createAccounts } from "../../online/accounts.ts";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const [device = "desktop", out] = process.argv.slice(2);
const sizes = { desktop: { width: 1280, height: 720 }, wide: { width: 2000, height: 1080 }, phone: { width: 844, height: 390, mobile: true }, portrait: { width: 390, height: 844, mobile: true } };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const site = await createSite({ code: path.resolve(import.meta.dirname, "../../../noname"), media: process.env.GAME_DIR ?? "D:/claude/noname" });
const page = await launch({ images: !!out, ...sizes[device] });
page.onDialog = text => !/重新启动/.test(text);
const shot = name => out && page.screenshot(path.join(out, `${device}-${name}.png`));
const result = {};
let bad = 1;
setTimeout(() => (console.log("总时限已到"), process.exit(1)), 110_000).unref();
try {
	const mobile = !["desktop", "wide"].includes(device);
	// 竖屏时会先提示横过来（mobile.mjs 专门测），这里当作玩家已经选了就这样玩
	await page.preload("sessionStorage.setItem('noname_portrait_ok', '1')");
	if (mobile) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
	await prepare(page, site.url, { mode: "identity", config: mobile ? { phonelayout: true, touchscreen: true } : {} });
	await page.goto(`${site.url}/?play=1`);
	await page.until("ui.menuContainer && document.querySelector('#noname-settings-button')", "设置按钮", 30_000);
	await sleep(1500);
	const errorsBefore = page.errors.length;
	await shot("关闭时");
	// 用真实的点按坐标，确认按钮没被别的东西挡住
	const tap = async selector => {
		const point = await page.run(`const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };`);
		if (mobile) for (const type of ["touchStart", "touchEnd"]) await page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchStart" ? [{ x: point.x, y: point.y }] : [] });
		else for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", clickCount: 1 });
		await sleep(400);
		return point;
	};
	const button = await tap("#noname-settings-button");
	const opened = () => page.run("return !ui.menuContainer.classList.contains('hidden')");
	result.点按能打开 = await opened();
	result.按钮在右上角 = button.x > sizes[device].width * 0.8 && button.y < 80 && Math.min(button.w, button.h) >= 36;
	result.左上角没有选项 = await page.run("return getComputedStyle(ui.config2).display === 'none'");
	result.占满全屏 = await page.run("const r = ui.menuContainer.querySelector('.menu.main').getBoundingClientRect(); return r.x <= 1 && r.y <= 1 && r.right >= innerWidth - 1 && r.bottom >= innerHeight - 1");

	// 逐个标签、逐个分类打开，看有没有横向溢出
	const tabs = await page.run("return [...ui.menuContainer.querySelectorAll('.menu-tab > div')].map(d => d.textContent)");
	const overflow = [];
	const press = "const press = n => n.dispatchEvent(lib.config.touchscreen ? new Event('touchend') : new MouseEvent('click'));";
	for (const [i, tab] of tabs.entries()) {
		await page.run(`${press} press(ui.menuContainer.querySelectorAll('.menu-tab > div')[${i}]);`);
		await sleep(350);
		const wide = await page.run("const c = ui.menuContainer.querySelector('.menu-content'); const w = c.getBoundingClientRect(); return [...c.querySelectorAll('.right.pane .config, .right.pane .ng-row, .left.pane .menubutton')].filter(n => n.offsetParent && n.getBoundingClientRect().right > w.right + 2).length");
		if (wide) overflow.push(`${tab} ${wide}`);
		await shot(`${i + 1}-${tab}`);
	}
	result.标签 = tabs.join("");
	// 分类接成一页：标题齐全，点左边会滚过去
	await page.run(`${press} press(ui.menuContainer.querySelectorAll('.menu-tab > div')[0]); await new Promise(r => setTimeout(r, 200)); press([...ui.menuContainer.querySelectorAll('.menu-content .left.pane > .menubutton')].find(n => n.textContent === '斗地主'));`);
	await sleep(500);
	result.分类接成一页 = await page.run("const h = [...ui.menuContainer.querySelectorAll('.menu-content .ng-section > header h2')], n = h.find(x => x.textContent === '斗地主').getBoundingClientRect(), c = ui.menuContainer.querySelector('.menu-content').getBoundingClientRect(); return h.length >= 8 && n.top >= c.top - 4 && n.top < c.bottom - 40");
	await shot("分组滚动");
	result.武将带技能 = await page.run(`${press} press(ui.menuContainer.querySelectorAll('.menu-tab > div')[2]); await new Promise(r => setTimeout(r, 400)); const e = [...ui.menuContainer.querySelectorAll('.menu-content .ng-entry')]; return e.length > 10 && e.filter(n => n.querySelector('.ng-summary b')).length > e.length * 0.8;`);
	// 用真实的触摸或鼠标点，和玩家一样；点图片、点下面的说明都能打开
	const card = "const n = document.querySelector('.menubg.charactercard'); if (!n) return false; const r = n.getBoundingClientRect(); return r.x >= 0 && r.y >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1";
	for (const [name, target] of [["图片", ".button"], ["说明", ".ng-summary"]]) {
		await tap(".menu-container:not(.hidden) .menu-tab > div:nth-child(3)");
		await page.run(`const n = ui.menuContainer.querySelector('.menu-content .ng-entry > ${target}'); document.querySelector('#test-target')?.removeAttribute('id'); n.id = 'test-target'; let c = n.parentElement; while (c.scrollHeight <= c.clientHeight + 1 || getComputedStyle(c).overflowY === 'visible') c = c.parentElement; const r = n.getBoundingClientRect(), bottom = Math.min(innerHeight, c.getBoundingClientRect().bottom); if (r.bottom > bottom) c.scrollTop += r.bottom - bottom + 20;`);
		await sleep(200);
		await tap("#test-target");
		await sleep(400);
		result[`点武将${name}有说明窗口`] = await page.run(card);
		if (name === "图片") await shot("武将说明");
		await sleep(600); // 引擎在这段时间里不理会关闭
		await page.run("document.querySelectorAll('.popup-container').forEach(n => n.querySelector('.charactercard') && n.dispatchEvent(lib.config.touchscreen ? new Event('touchend') : new MouseEvent('click')))");
		await sleep(400);
	}
	result.卡牌带效果 = await page.run(`${press} press(ui.menuContainer.querySelectorAll('.menu-tab > div')[3]); await new Promise(r => setTimeout(r, 400)); const e = [...ui.menuContainer.querySelectorAll('.menu-content .ng-entry')]; return e.length > 10 && e.filter(n => n.querySelector('.ng-summary p')?.textContent.length > 6).length > e.length * 0.8;`);
	result.没有超出屏幕 = overflow.length ? overflow.join("、") : true;
	// 文字在屏幕上的实际大小：竖屏手机上整页会被缩小
	result.字够大 = await page.run("const n = ui.menuContainer.querySelector('.menu-tab > div'); return (n.getBoundingClientRect().height / innerWidth) * " + sizes[device].width + " >= 36");

	// 搜索并跳到那一项
	await page.run(`const s = document.querySelector('.ng-settings-search'); s.value = '游戏速度'; s.dispatchEvent(new Event('input', { bubbles: true }));`);
	await sleep(300);
	result.能搜到 = await page.run("return [...document.querySelectorAll('.ng-settings-found > button')].some(b => /游戏速度/.test(b.textContent))");
	await shot("搜索");
	await page.run("document.querySelector('.ng-settings-found > button').click()");
	await sleep(500);
	result.跳到那一项 = await page.run("const n = document.querySelector('.config.ng-found'); if (!n) return false; const r = n.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && /游戏速度/.test(n.textContent)");
	await shot("跳转");

	// 真的改一项：打开下拉，选另一个值
	const before = await page.run("return lib.config.game_speed");
	await page.run(`${press} press(document.querySelector('.config.ng-found'));`);
	await sleep(400);
	result.下拉完整可见 = await page.run("const r = document.querySelector('.popup-container:not(.hidden) > .menu').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1");
	await shot("下拉");
	await page.run(`${press} press([...document.querySelectorAll('.popup-container:not(.hidden) > .menu > div')].find(d => d._link !== lib.config.game_speed));`);
	await sleep(300);
	result.改了就生效 = (await page.run("return lib.config.game_speed")) !== before;
	await page.run("document.querySelectorAll('.popup-container:not(.hidden)').forEach(n => n.click())");
	await sleep(200);

	// 联机头像：点一下就打开全部武将，搜索、选中、保存
	await page.run(`const s = document.querySelector('.ng-settings-search'); s.value = '联机头像'; s.dispatchEvent(new Event('input', { bubbles: true })); await new Promise(r => setTimeout(r, 200)); document.querySelector('.ng-settings-found > button').click();`);
	await sleep(400);
	await tap(".config.ng-found > div");
	await page.until("document.querySelectorAll('#noname-gallery .ng-card').length >= 40", "头像列表", 8000);
	result.头像总数 = parseInt(await page.run("return document.querySelector('.ng-count').textContent"));
	await sleep(1200);
	result.头像够大 = await page.run("return [...document.querySelectorAll('#noname-gallery .ng-card')].slice(0, 5).every(n => n.offsetHeight > 150)");
	await shot("选头像");
	await page.run("const s = document.querySelector('#noname-gallery input'); s.value = '赵云'; s.dispatchEvent(new Event('input', { bubbles: true }));");
	await sleep(500);
	await page.run("document.querySelector('#noname-gallery .ng-card').click()");
	await sleep(300);
	result.选了就保存 = await page.run("return /赵云/.test(lib.translate[lib.config.connect_avatar]) && !document.querySelector('#noname-gallery') && /赵云/.test(document.querySelector('.config.ng-found > div').textContent)");

	// 触屏上点关闭
	await tap(".ng-settings-close");
	result.能关闭 = !(await opened());
	result.关闭后继续游戏 = await page.run("return !_status.paused2");
	const errors = page.errors.slice(errorsBefore);
	result.页面报错 = errors.length;
	errors.slice(0, 5).forEach(e => console.log("报错", e.slice(0, 300)));
	bad = Object.values(result).some(v => v === false) || errors.length || overflow.length ? 1 : 0;
} catch (error) {
	console.log(error.message);
}
console.log(bad ? "✖" : "✔", device, JSON.stringify(result));
await page.close();
site.close();
process.exit(bad);
