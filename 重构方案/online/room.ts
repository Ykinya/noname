/**
 * 打完一局后回到原来的房间。
 *
 * 引擎每局结束都要重载页面才能开下一局，原来的做法是房主 15 秒后自己重载、房间随之解散，其他人要手动点对按钮才跟得上。
 * 现在：房主先请网关保留房间，双方各自倒计时重载，回来后由网关把所有人接回同一个房间；房主不回来就由下一位成员接手。
 */
import { REJOIN_FLAG } from "./client.ts";

const SECONDS = 15;

interface Engine {
	game: any;
	lib: any;
	ui: any;
	_status: any;
}

/** 屏幕下方的提示条。只用内联样式，不受皮肤影响 */
function bar(text: string, buttons: [string, () => void][]): { text(value: string): void; close(): void } {
	document.querySelector("#noname-room-bar")?.remove();
	const node = document.createElement("div");
	node.id = "noname-room-bar";
	node.style.cssText =
		"position:fixed;left:50%;bottom:max(12px,env(safe-area-inset-bottom));transform:translateX(-50%);z-index:99999;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px 12px;box-sizing:border-box;max-width:94vw;padding:10px 16px;border-radius:10px;background:rgba(30,20,12,.92);border:1px solid #a98c5b;box-shadow:0 2px 14px rgba(0,0,0,.6);color:#f3e3c0;font:16px/1.5 sans-serif;text-align:center;pointer-events:auto";
	const label = document.createElement("span");
	label.textContent = text;
	node.append(label);
	for (const [name, action] of buttons) {
		const button = document.createElement("button");
		button.textContent = name;
		button.style.cssText = "min-height:40px;padding:4px 16px;border:1px solid #c9a565;border-radius:8px;background:linear-gradient(#7a5128,#4c2f14);color:#ffeec4;font:inherit;cursor:pointer";
		button.addEventListener("click", action);
		node.append(button);
	}
	// 不让点击穿透到牌桌
	for (const type of ["click", "mousedown", "touchstart", "touchend"]) node.addEventListener(type, event => event.stopPropagation());
	document.body.append(node);
	return { text: value => void (label.textContent = value), close: () => node.remove() };
}

/** 终局时调用。host 表示这台浏览器是不是房主 */
export function stayInRoom({ game, lib, ui }: Engine, host: boolean): boolean {
	if (!game.ws?.keepsRooms || typeof game.roomId !== "string" || game.observe) return false;
	const setting = host ? "tmp_owner_roomId" : "tmp_user_roomId";
	const roomId = game.roomId;
	if (host) game.send("server", "rest", false);
	game.saveConfig(setting, roomId);

	let left = SECONDS, done = false;
	const reload = (back: boolean) => {
		if (done) return;
		done = true;
		clearInterval(timer);
		sessionStorage.setItem(REJOIN_FLAG, "1"); // 重载后自动连上大厅
		if (back) return game.reload();
		// 离开：房主让出房间；都不再记着这个房间
		if (host) game.send("server", "rest", true);
		game.saveConfig("reconnect_info");
		game.saveConfig(setting, undefined, false, () => game.reload());
	};
	const message = () => `本局结束，${left} 秒后回到房间`;
	const panel = bar(message(), [
		["立即返回", () => reload(true)],
		["离开房间", () => reload(false)],
	]);
	const timer = setInterval(() => (--left > 0 ? panel.text(message()) : reload(true)), 1000);
	// 引擎自己的“退出房间”“重新开始”和上面的按钮重复，而且会绕过保留房间的步骤
	setTimeout(() => {
		for (const name of ["exit", "restart"]) {
			ui[name]?.close?.();
			delete ui[name];
		}
	}, 0);
	return true;
}

let waiting: ReturnType<typeof bar> | null = null;

/** 房主还没回来，网关让我们先等着 */
export function waitForRoom({ game, ui }: Engine, hostName: string): void {
	ui.create.connecting(true);
	waiting?.close();
	waiting = bar(`正在等 ${hostName} 重新打开房间……`, [
		[
			"不等了",
			() => {
				game.send("server", "stopwaiting");
				enteredRoom();
			},
		],
	]);
}

/** 已经进了房间，或不再等待 */
export function enteredRoom(): void {
	waiting?.close();
	waiting = null;
}

/** 接手房间时沿用原来的房间设置 */
export function takeOverConfig(lib: any, config: any): void {
	const { gameStarted, observeReady, number, rules, ...settings } = config;
	lib.configOL = settings;
}
