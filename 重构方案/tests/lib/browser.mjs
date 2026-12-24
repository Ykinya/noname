// 用调试协议驱动一个独立的无头 Edge / Chrome。配置目录是临时的，不碰用户自己的浏览器。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CANDIDATES = [
	process.env.BROWSER_PATH,
	"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
	"C:/Program Files/Microsoft/Edge/Application/msedge.exe",
	"C:/Program Files/Google/Chrome/Application/chrome.exe",
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function launch({ width = 1280, height = 720, mobile = false, images = true, args = [] } = {}) {
	const exe = CANDIDATES.find(p => p && fs.existsSync(p));
	if (!exe) throw new Error("找不到 Edge 或 Chrome，可用环境变量 BROWSER_PATH 指定");
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), "noname-test-"));
	const child = spawn(exe, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--mute-audio", "--disable-extensions", "--disable-sync", `--window-size=${width},${height}`, ...(images ? [] : ["--blink-settings=imagesEnabled=false", "--disable-gpu"]), ...(process.env.BROWSER_ARGS?.split(" ") ?? []), ...args, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
	// 留着浏览器自己的报错，启动失败时有据可查
	let complaint = "";
	child.stderr.on("data", d => (complaint = (complaint + d).slice(-1500)));
	child.stderr.unref?.();
	process.on("exit", () => child.kill()); // 测试中途出错时也不留下浏览器
	const portFile = path.join(profile, "DevToolsActivePort");
	// 构建机上第一次启动可能要十几秒
	const ready = () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").includes("\n");
	for (let i = 0; i < 600 && !ready(); i++) {
		if (child.exitCode !== null) throw new Error(`浏览器启动后就退出了（${child.exitCode}）：${exe}\n${complaint}`);
		await sleep(100);
	}
	if (!ready()) throw new Error(`浏览器 60 秒内没有启动好：${exe}\n${complaint}`);
	const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
	const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
	const ws = new WebSocket(targets.find(t => t.type === "page").webSocketDebuggerUrl);
	await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));

	const pending = new Map();
	let nextId = 0;
	const page = { errors: [], dialogs: [], loads: 0, onDialog: () => true };
	page.send = (method, params = {}) =>
		new Promise((resolve, reject) => {
			pending.set(++nextId, { resolve, reject });
			ws.send(JSON.stringify({ id: nextId, method, params }));
		});
	ws.onmessage = event => {
		const m = JSON.parse(event.data);
		if (m.id) {
			const p = pending.get(m.id);
			pending.delete(m.id);
			return m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
		}
		page.onEvent?.(m);
		if (m.method === "Page.javascriptDialogOpening") {
			page.dialogs.push(m.params.message);
			page.send("Page.handleJavaScriptDialog", { accept: page.onDialog(m.params.message) }).catch(() => {});
		} else if (m.method === "Runtime.exceptionThrown") {
			const d = m.params.exceptionDetails;
			page.errors.push(d.exception?.description ?? d.text);
		} else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
			page.errors.push(`console: ${m.params.args.map(a => a.description ?? a.value).join(" ")}`);
		} else if (m.method === "Page.frameNavigated" && !m.params.frame.parentId) page.loads++;
	};
	ws.onclose = () => {
		for (const p of pending.values()) p.reject(new Error("浏览器已关闭"));
		pending.clear();
	};
	await page.send("Page.enable");
	await page.send("Runtime.enable");
	if (mobile) await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });

	/** 在页面里执行一段函数体；引擎对象已按名字备好 */
	page.run = async (body, timeout = 20_000) => {
		// 必须等页面解析完：抢在模块映射（importmap）之前导入引擎，会让整个页面的模块加载失效
		const expression = `(async()=>{if(document.readyState==="loading"||!document.querySelector('script[type="importmap"]'))throw new Error("页面还没准备好");const {lib,game,ui,get,ai,_status}=await import("/noname.js");${body}})()`;
		const result = await Promise.race([page.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }), sleep(timeout).then(() => null)]);
		if (!result) throw new Error(`页面 ${timeout} 毫秒内没有返回：${body.slice(0, 80)}`);
		if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
		return result.result.value;
	};
	page.until = async (condition, what, timeout = 20_000) => {
		timeout *= Number(process.env.BROWSER_PATIENCE) || 1; // 测远处的服务器时，加载本来就慢，按倍数放宽
		const start = Date.now();
		for (;;) {
			const value = await page.run(`return !!(${condition})`).catch(() => false); // 页面正在跳转时会失败
			if (value) return;
			if (Date.now() - start > timeout) {
				const where = await page.send("Runtime.evaluate", { expression: "location.href + ' ' + document.readyState + ' ' + document.body?.innerText.slice(0, 200)", returnByValue: true }).catch(e => ({ result: { value: e.message } }));
				throw new Error(`等待超时：${what}\n页面：${where.result.value}\n弹窗：${page.dialogs.slice(-3).map(d => d.slice(0, 200)).join(" / ")}\n报错：${page.errors.slice(-3).map(e => e.slice(0, 300)).join(" / ")}`);
			}
			await sleep(100);
		}
	};
	page.goto = url => page.send("Page.navigate", { url });
	page.preload = source => page.send("Page.addScriptToEvaluateOnNewDocument", { source });
	page.screenshot = async file => {
		const { data } = await page.send("Page.captureScreenshot", { format: "png" });
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, Buffer.from(data, "base64"));
	};
	page.close = async () => {
		const exited = new Promise(resolve => child.once("exit", resolve));
		await page.send("Browser.close").catch(() => {});
		await Promise.race([exited, sleep(3000).then(() => child.kill())]);
		for (let i = 0; i < 10; i++) {
			try {
				fs.rmSync(profile, { recursive: true, force: true });
				break;
			} catch {
				await sleep(200); // 浏览器刚退出时文件可能还被占用
			}
		}
	};
	return page;
}

/** 打开网址后先到主界面：点“联机大厅”进去。已经在大厅（例如打完一局重载）就直接返回 */
export async function enterHall(page, ms = 40_000) {
	for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 200))) {
		const { result } = await page.send("Runtime.evaluate", { returnByValue: true, expression: "(() => { const n = document.querySelector('#noname-home [data-mode=connect]:not(.chosen)'); n?.click(); return !!n; })()" }).catch(() => ({ result: {} }));
		if (result.value || (await page.run("return !!(game.onlinehall && ui.rooms)").catch(() => false))) break;
	}
	await page.until("game.onlinehall && ui.rooms", "进大厅", ms);
}

/**
 * 首次打开并写好设置，之后每次打开 url + "/?play=1" 就直接进入对应模式。
 * config 的键是设置名；modeConfig 是 { 模式名: { 设置名: 值 } }。
 */
export async function prepare(page, url, options) {
	// 首次打开要写入数据库并跳转，偶尔会撞上跳转而失败，重来即可
	for (let attempt = 1; ; attempt++) {
		try {
			return await prepareOnce(page, url, options);
		} catch (error) {
			if (attempt === 3) throw error;
		}
	}
}

async function prepareOnce(page, url, { mode = "identity", config = {}, modeConfig = {} } = {}) {
	await page.goto(`${url}/start`);
	await page.until(`location.search==="?play=1" && document.querySelector("#arena, #splash")`, "首次进入游戏", 20_000);
	const settings = { mode, new_tutorial: true, show_splash: "off", layout: "nova", game_speed: "vvfast", background_music: "music_off", extension_十周年UI_welcomeVersion: "1.5.2", ...config };
	await page.run(`
		const base = ${JSON.stringify(settings)}, modes = ${JSON.stringify(modeConfig)};
		await Promise.all(Object.entries(base).map(([k, v]) => game.promises.saveConfig(k, v)));
		await game.promises.saveConfig("version", lib.version); // 否则会弹出更新日志
		for (const m of ["identity", "guozhan", "doudizhu", "single", "versus", "boss", "brawl", "chess", "tafang"]) modes[m] = { change_card: "none", ...modes[m] }; // 不让手气卡的询问挡住自动测试
		await Promise.all(Object.entries(modes).flatMap(([m, o]) => Object.entries(o).map(([k, v]) => game.promises.saveConfig(k, v, m))));
	`);
	// 模式设置的默认值要等菜单建好才写入。加速后的对局会跑在它前面，所以先等它写完并存下来。
	await page.goto(`${url}/?play=1&prepare=${mode}`);
	await page.until(`lib.config.mode==="${mode}" && Object.keys(lib.config.mode_config["${mode}"] ?? {}).some(k => k.startsWith("choice_"))`, "模式默认设置", 30_000);
	// 通用设置的默认值（显示连环、整理手牌等按钮）同样要等菜单建好才写入，漏掉的话界面会缺东西
	await page.until(`lib.config.show_sortcard !== undefined && lib.config.show_commonCardpile !== undefined && (await game.getDB("config", "show_sortcard")) !== undefined`, "通用默认设置", 30_000);
	await page.run(`
		for (let count = -1; count !== Object.keys(lib.config.mode_config["${mode}"]).length; ) {
			count = Object.keys(lib.config.mode_config["${mode}"]).length;
			await new Promise(r => setTimeout(r, 800));
		}
		await Promise.all(Object.entries(lib.config.mode_config["${mode}"]).map(([k, v]) => game.promises.saveConfig(k, v, "${mode}")));
	`);
}
