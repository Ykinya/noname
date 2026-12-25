/**
 * 起始页：在进游戏前把设置写好（账号资料、扩展、联机地址、背景、手机触屏模式），这样不用改引擎源码，游戏也只需加载一次。
 */
import { ACCOUNT_FLAG, isAccountKey, PENDING } from "./account-keys.ts";

interface Options {
	extensions: string[];
	lobbyPath: string;
	accounts: boolean;
	/** 新玩家的初始设置。自己设过的不改 */
	defaults: Record<string, unknown>;
}
interface Account {
	user: { id: number };
	onlineKey: string;
	profile: Record<string, unknown>;
	lobbyUrl: string;
	trustLobby: boolean;
}

const PREFIX = "noname_0.9_";
const DEFAULT_BACKGROUND = "planetarian_bg";
const message = document.getElementById("msg")!;
const { extensions, lobbyPath, accounts, defaults } = JSON.parse(document.getElementById("options")!.textContent!) as Options;
const agent = navigator.userAgent.toLowerCase();

const wait = <T>(request: IDBRequest<T>) =>
	new Promise<T>((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});

/** 上次打开后一直没有进入游戏，多半是某个扩展出错：让玩家选择停用全部扩展再进。8 秒不选就照常启动 */
async function askSafeMode(): Promise<boolean> {
	const safe = await new Promise<boolean>(choose => {
		message.textContent = "上次没能进入游戏。";
		for (const [text, value] of [["照常启动", false], ["安全模式：停用全部扩展", true]] as const) {
			const button = document.createElement("button");
			button.className = "ng-btn";
			button.textContent = text;
			button.onclick = () => choose(value);
			message.after(button);
		}
		setTimeout(choose, 8000, false);
	});
	document.querySelectorAll("button").forEach(button => button.remove());
	message.textContent = "正在启动无名杀……";
	return safe;
}

const post = (body: unknown) => fetch("/account/profile", { method: "PATCH", headers: { "Content-Type": "application/json", "X-Noname": "1" }, body: JSON.stringify(body) });

/** 取回账号资料。没登录时返回 null，并已经转去登录页 */
async function loadAccount(): Promise<Account | null> {
	let response = await fetch("/account/start");
	if (response.status === 401) {
		location.replace("/login");
		return null;
	}
	if (!response.ok) throw new Error("读取账号资料失败：" + response.status);
	let account = (await response.json()) as Account;
	// 在游戏里重置过：本机的标记没了，这个标签页的还在
	if (sessionStorage.getItem(ACCOUNT_FLAG) === String(account.user.id) && !localStorage.getItem(ACCOUNT_FLAG)) {
		await post({ reset: true });
		response = await fetch("/account/start");
		if (!response.ok) throw new Error("读取账号资料失败：" + response.status);
		account = (await response.json()) as Account;
	}
	try {
		const { user, changes } = JSON.parse(localStorage.getItem(PENDING) ?? "{}");
		if (user === String(account.user.id) && changes) {
			for (const [key, value] of Object.entries(changes)) value === null ? delete account.profile[key] : (account.profile[key] = value);
			await post({ changes });
		}
	} catch {}
	localStorage.removeItem(PENDING);
	return account;
}

/** 把账号资料写进引擎的设置表 */
async function applyAccount(store: IDBObjectStore, { user, profile, onlineKey }: Account): Promise<Record<string, unknown> | null> {
	const id = String(user.id), before = localStorage.getItem(ACCOUNT_FLAG);
	const keys = (await wait(store.getAllKeys())) as string[], values = await wait(store.getAll());
	const local = Object.fromEntries(keys.map((key, i) => [key, values[i]]).filter(([key, value]) => isAccountKey(key) && value !== undefined));
	let upload: Record<string, unknown> | null = null;
	if (before !== id) {
		const isNew = Object.keys(profile).every(key => key === "connect_nickname" || key === "image_background");
		if (before === null && !sessionStorage.getItem(ACCOUNT_FLAG) && isNew && Object.keys(local).length) {
			// 以前没有账号时在这台设备上玩过：第一次登录就把原来的设置带进新账号
			upload = local;
			profile = { ...profile, ...local };
		} else for (const key of Object.keys(local)) store.delete(key); // 换了账号：不留下别人的设置
	}
	for (const [key, value] of Object.entries(profile)) store.put(value, key);
	localStorage.setItem(ACCOUNT_FLAG, id);
	sessionStorage.setItem(ACCOUNT_FLAG, id);
	localStorage.setItem(PREFIX + "key", onlineKey);
	return upload;
}

/** 把启动包（pack.mjs）下载下来放进代码缓存。不成功也没关系，之后会逐个下载 */
async function downloadPack(version: string): Promise<void> {
	const cache = await caches.open("noname-code-" + version), done = "/online/pack-done";
	if (await cache.match(done)) return;
	const response = await fetch("/online/pack");
	if (!response.ok || !response.body) return;
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader(), saving: Promise<void>[] = [];
	let rest = "", total = 0, received = 0, files = 0, expected = -1;
	for (;;) {
		const { value, done: ended } = await reader.read();
		if (ended) break;
		received += value.length;
		const lines = (rest + value).split("\n");
		rest = lines.pop()!;
		for (const line of lines) {
			const entry = JSON.parse(line);
			if (expected < 0) {
				expected = entry.files;
				total = entry.chars;
				continue;
			}
			const body = entry.e ? Uint8Array.from(atob(entry.b), c => c.charCodeAt(0)) : entry.b;
			saving.push(cache.put(encodeURI(entry.u), new Response(body, { headers: { "Content-Type": entry.t } })));
			files++;
		}
		if (total) message.textContent = `正在下载游戏文件 ${Math.min(99, Math.round((received / total) * 100))}%`;
	}
	await Promise.all(saving);
	if (files === expected) await cache.put(done, new Response("1"));
	message.textContent = "正在进入游戏……";
}

/**
 * 启用代码缓存（sw.ts）。版本不同就换新的，等它接管以后再进游戏，第一次下载的代码才存得下来。
 * 缓存程序最多等 4 秒；用不了就把旧的注销，绝不让旧缓存挡着新版本。
 */
async function useCodeCache(): Promise<void> {
	const workers = navigator.serviceWorker;
	if (!workers) return;
	const give = (ms: number) => new Promise<null>(resolve => setTimeout(resolve, ms, null));
	try {
		const version = await fetch("/online/version", { cache: "no-store" }).then(r => (r.ok ? r.text() : Promise.reject(r.status)));
		const url = new URL("/online/sw.js?v=" + version, location.href).href;
		const ready = () => workers.controller?.scriptURL === url;
		if (ready()) return await downloadPack(version).catch(error => console.warn("启动包没有下载成", error));
		const taken = new Promise<void>(resolve => workers.addEventListener("controllerchange", () => ready() && resolve()));
		const registered = workers.register(url, { scope: "/", updateViaCache: "none" });
		// 缓存程序装好之前就可以开始下载；它一直装不好时，下载来的也用不上，不必等
		const pack = downloadPack(version).catch(error => console.warn("启动包没有下载成", error));
		if ((await Promise.race([registered.then(() => taken).then(() => true), give(4_000)])) || ready()) return await pack;
	} catch (error) {
		console.warn("代码缓存没有启用", error);
	}
	for (const registration of await workers.getRegistrations()) await registration.unregister();
}

/** 返回能不能进游戏 */
async function start(): Promise<boolean> {
	let safe = new URLSearchParams(location.search).has("safe");
	if (!safe && localStorage.getItem("noname_boot_pending")) safe = await askSafeMode();
	const cache = useCodeCache().catch(() => {});
	const account = accounts ? await loadAccount() : null;
	if (accounts && !account) return false;

	localStorage.setItem("noname_boot_pending", "1");
	if (!localStorage.getItem(PREFIX + "loadtime")) localStorage.setItem(PREFIX + "loadtime", "60000");
	sessionStorage.setItem("canUseTs", "false");
	// 库名、版本、表结构与 noname/init/index.js 保持一致
	const open = indexedDB.open(PREFIX + "data", 4);
	open.onupgradeneeded = () => {
		const db = open.result, has = db.objectStoreNames;
		if (!has.contains("video")) db.createObjectStore("video", { keyPath: "time" });
		for (const name of ["image", "audio", "config", "data"]) if (!has.contains(name)) db.createObjectStore(name);
	};
	const db = await wait(open);
	const tx = db.transaction("config", "readwrite"), store = tx.objectStore("config");
	const done = new Promise((resolve, reject) => {
		tx.oncomplete = resolve;
		tx.onabort = tx.onerror = () => reject(tx.error);
	});
	const upload = account && (await applyAccount(store, account));
	const [saved, touched, lastIp, background] = await Promise.all(["extensions", "totouched", "last_ip", "image_background"].map(key => wait(store.get(key))));
	const old: string[] = Array.isArray(saved) ? saved : [];
	for (const name of extensions) if (!old.includes(name) && !(account && `extension_${name}_enable` in account.profile)) store.put(true, `extension_${name}_enable`);
	if (safe) for (const name of [...old, ...extensions]) store.put(false, `extension_${name}_enable`);
	store.put([...new Set([...old, ...extensions])], "extensions");

	// 联机的玩家：开房时不弹新手向导，它会挡住房间。可以在“其它”里重新打开
	if (account) defaults.new_tutorial = true;
	// 点开武将时直接看技能，简介在旁边一页
	defaults.show_charactercardMode ??= "skill";
	// 没动过“自动确认”的，保持选好以后再点一次确定；自己打开过的就一直开着
	defaults.auto_confirm ??= false;
	for (const [key, value] of Object.entries(defaults)) if ((await wait(store.get(key))) === undefined) store.put(value, key);

	const lobby = account?.lobbyUrl || `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${lobbyPath}`;
	// 联机地址沿用最近连过的那个。还没连过，或记着的是本站以前的默认地址，就换成现在的
	const siteLobby = localStorage.getItem("noname_lobby_default");
	if (!lastIp || lastIp === siteLobby || (account && siteLobby === null)) store.put(lobby, "last_ip");
	localStorage.setItem("noname_lobby_default", lobby);
	// 第一次来的玩家还没有背景设置：默认用“星梦”。自己选过的（包括选了“默认”）不改
	if (background === undefined) store.put(DEFAULT_BACKGROUND, "image_background");
	// 引擎先按这一项显示背景，再读设置
	if (account || background === undefined) localStorage.setItem(PREFIX + "background", background ?? DEFAULT_BACKGROUND);
	if (!touched && "ontouchstart" in document) {
		store.put(true, "totouched");
		store.put(true, "touchscreen");
		if (/iphone|android/.test(agent)) store.put(true, "phonelayout");
	}
	// 打开网址总是先到主界面；只有接受了好友邀请才直接进大厅
	sessionStorage.setItem("noname_return_to_mode_select", "true");
	if (account && sessionStorage.getItem("noname_join_room") && !safe) {
		sessionStorage.removeItem("noname_return_to_mode_select");
		// 直接进联机模式并自动连接（mode/connect.js 的补丁 E4）
		store.put("connect", "mode");
		localStorage.setItem(PREFIX + "directstart", "true");
		sessionStorage.setItem("noname_online_rejoin", "1");
	}
	if (account?.trustLobby) {
		const key = "security_grantedServers";
		let granted: Record<string, boolean> = {};
		try {
			granted = JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
		} catch {}
		// 玩家自己选过“不信任”的，尊重他的选择
		if (granted[lobby] === undefined) localStorage.setItem(key, JSON.stringify({ ...granted, [lobby]: true }));
	}
	await done;
	db.close();
	if (upload) await post({ changes: upload }).catch(() => {});
	await cache;
	return true;
}

if (/firefox/.test(agent)) message.textContent = "无名杀暂不支持 Firefox，请用 Edge 或 Chrome 打开。";
else
	start()
		.then(ready => ready && location.replace("/?play=1"))
		.catch(error => {
			console.error(error);
			// 账号资料没取到就进去，会用错设置、还可能把旧的覆盖掉，所以让玩家重试
			if (!accounts) return location.replace("/?play=1");
			message.textContent = "没能读取账号资料，请检查网络。";
			const button = document.createElement("button");
			button.className = "ng-btn primary";
			button.textContent = "重试";
			button.onclick = () => location.reload();
			message.after(button);
		});
