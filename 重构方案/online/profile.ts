/**
 * 把玩家改过的设置存到账号里。引擎保存设置时顺手通知这里，攒一小会儿一起发送。
 * 没有启用账号的网站上什么都不做。载入由起始页负责（start.ts）。
 */
import { ACCOUNT_FLAG, isAccountKey, PENDING } from "./account-keys.ts";

let fresh: Record<string, unknown> = {};
let timer = 0;
let failures = 0;

const owner = () => localStorage.getItem(ACCOUNT_FLAG);
/** 没送到的改动先放在本机，网络断了、页面关了也不丢；下次打开时由起始页补交 */
function stored(): Record<string, unknown> {
	try {
		const { user, changes } = JSON.parse(localStorage.getItem(PENDING) ?? "{}");
		return user === owner() && changes ? changes : {};
	} catch {
		return {};
	}
}
function store(changes: Record<string, unknown>): void {
	if (Object.keys(changes).length) localStorage.setItem(PENDING, JSON.stringify({ user: owner(), changes }));
	else localStorage.removeItem(PENDING);
}

async function flush(leaving = false): Promise<void> {
	clearTimeout(timer);
	timer = 0;
	if (!owner()) return;
	let changes: Record<string, unknown>, body: string;
	try {
		changes = { ...stored(), ...fresh };
		fresh = {};
		if (!Object.keys(changes).length) return;
		store(changes);
		body = JSON.stringify({ changes });
	} catch {
		return; // 有存不了的值，或本机空间满了：放弃这一批
	}
	try {
		// 页面关闭时普通请求会被取消；keepalive 能发完，但浏览器限制在 64 KB 以内
		const response = await fetch("/account/profile", { method: "PATCH", keepalive: leaving && body.length < 20_000, headers: { "Content-Type": "application/json", "X-Noname": "1" }, body });
		// 登录过期或服务器出错：留着，下次再交。其他拒绝（例如太大）重试也没用
		if (response.status === 401 || response.status >= 500) throw new Error(String(response.status));
		const left = stored();
		for (const [key, value] of Object.entries(changes)) if (JSON.stringify(left[key]) === JSON.stringify(value)) delete left[key];
		store(left);
		failures = 0;
	} catch {
		if (!leaving && ++failures < 8) schedule(2000 * 2 ** failures);
	}
}
function schedule(delay: number): void {
	if (!timer) timer = window.setTimeout(flush, delay);
}

/** 引擎补丁 E12 在每次保存设置时调用 */
export function rememberSetting(key: string, value: unknown): void {
	if (!isAccountKey(key) || !owner()) return;
	fresh[key] = value === undefined ? null : value;
	schedule(1500);
}

if (sessionStorage.getItem(ACCOUNT_FLAG) && !owner()) {
	// 引擎的“重置游戏”清空了本机数据：回起始页，把账号里的设置也重置，否则下次又会载入回来
	location.replace("/start");
} else {
	window.addEventListener("pagehide", () => void flush(true));
	document.addEventListener("visibilitychange", () => void (document.visibilityState === "hidden" && flush(true)));
}
