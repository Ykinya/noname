/**
 * 好友和邀请：右侧的好友面板、在线状态、邀请进房间。
 * 服务器用一条长连接（EventSource）推送变化；断了浏览器会自动重连。没有启用账号的网站上不出现。
 */
import { ACCOUNT_FLAG } from "./account-keys.ts";
import { avatarOf } from "./gallery.ts";

interface Friend {
	id: number;
	name: string;
	nickname: string;
	avatar: string;
	online: boolean;
	where: string;
}
interface State {
	friends: Friend[];
	incoming: Friend[];
	outgoing: Friend[];
}
/** 要去的房间，重载页面后由大厅读取 */
const JOIN_FLAG = "noname_join_room";

let engine: any;
let state: State = { friends: [], incoming: [], outgoing: [] };
let panel: HTMLElement | null = null;
const badges = new Set<HTMLElement>();

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) => {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
};
async function request(path: string, body: unknown): Promise<any> {
	const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Noname": "1" }, body: JSON.stringify(body) }).catch(() => null);
	if (!response) throw new Error("连不上服务器，请检查网络");
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(data.error ?? "服务器没有响应");
	return data;
}

/** 现在能邀请别人进来的房间号；不在等人的房间里就没有 */
const openRoom = (): string | null => {
	const { game, _status } = engine;
	return _status.waitingForPlayer && !_status.gameStarted && typeof game.roomId === "string" ? game.roomId : null;
};
const whereAmI = () => {
	const { game, _status } = engine;
	if (_status.waitingForPlayer && !_status.gameStarted) return "在房间里";
	if (game.onlinehall && !_status.gameStarted) return "在大厅";
	if (_status.gameStarted || game.phaseNumber > 0) return _status.connectMode ? "联机对局中" : "单机对局中";
	return "在线";
};

export function startFriends(value: any): void {
	engine = value;
	if (!localStorage.getItem(ACCOUNT_FLAG) || panel) return;
	const status = element("p", { className: "ng-friend-note" }), list = element("div", { className: "ng-friend-list" });
	const input = element("input", { type: "text", className: "ng-chat-input", placeholder: "输入对方的账号名", maxLength: 16, autocomplete: "off", spellcheck: false });
	const say = (text: string, good = false) => ((status.textContent = text), status.classList.toggle("good", good));
	const close = element("button", { type: "button", className: "ng-btn small", textContent: "收起", onclick: () => toggleFriends(false) });
	const form = element("form", { className: "ng-chat-form" }, input, element("button", { className: "ng-btn small primary", textContent: "加好友" }));
	panel = element("aside", { id: "noname-friends", className: "ng-chat" }, element("header", {}, element("h2", { className: "ng-title", textContent: "好友" }), close), form, status, list);
	panel.setAttribute("aria-label", "好友");
	panel.inert = true;
	for (const type of ["click", "touchend", "touchstart", "pointerdown", "mousedown"]) panel.addEventListener(type, event => event.stopPropagation(), { passive: true });
	input.addEventListener("keydown", event => event.stopPropagation());

	const act = async (path: string, body: unknown, done: string) => {
		try {
			state = await request(path, body);
			render();
			say(done, true);
		} catch (error) {
			say((error as Error).message);
		}
	};
	form.onsubmit = async event => {
		event.preventDefault();
		const name = input.value.trim();
		if (!name) return;
		await act("/account/friends", { add: name }, "已发出申请，等对方同意");
		if (status.classList.contains("good")) input.value = "";
	};
	const row = (friend: Friend, ...buttons: HTMLElement[]) => {
		const image = element("img", { src: avatarOf(friend.avatar), alt: "" });
		image.onerror = () => ((image.onerror = null), (image.src = avatarOf("caocao")));
		return element("article", { className: "ng-friend" + (friend.online ? " online" : "") }, image, element("div", {}, element("b", { textContent: friend.nickname }), element("small", { textContent: `${friend.name}　${friend.online ? friend.where || "在线" : "离线"}` })), ...buttons);
	};
	const button = (text: string, kind: string, onclick: () => void) => element("button", { type: "button", className: `ng-btn small ${kind}`, textContent: text, onclick });
	const render = () => {
		const room = openRoom(), { friends, incoming, outgoing } = state;
		const part = (title: string, rows: HTMLElement[]) => (rows.length ? [element("h3", { textContent: title }), ...rows] : []);
		const online = friends.filter(f => f.online), offline = friends.filter(f => !f.online);
		const remove = (f: Friend) => button("删除", "", () => confirm(`删除好友 ${f.nickname}？`) && act("/account/friends", { remove: f.id }, "已删除"));
		list.replaceChildren(
			...part("好友申请", incoming.map(f => row(f, button("同意", "primary", () => act("/account/friends", { accept: f.id }, `已和 ${f.nickname} 成为好友`)), button("拒绝", "", () => act("/account/friends", { remove: f.id }, "已拒绝"))))),
			...part(`在线 ${online.length}`, online.map(f => row(f, room ? button("邀请", "primary", () => invite(f, say)) : remove(f)))),
			...part("等待对方同意", outgoing.map(f => row(f, button("撤回", "", () => act("/account/friends", { remove: f.id }, "已撤回"))))),
			...part(`离线 ${offline.length}`, offline.map(f => row(f, remove(f)))),
			...(friends.length + incoming.length + outgoing.length ? [] : [element("p", { className: "ng-friend-note", textContent: "还没有好友。让朋友告诉你他的账号名，在上面添加。" })])
		);
		for (const badge of badges) badge.textContent = incoming.length ? String(incoming.length) : "";
	};
	panel.addEventListener("noname-refresh", render);
	document.body.append(panel);

	const source = new EventSource("/account/events");
	source.addEventListener("friends", event => {
		state = JSON.parse((event as MessageEvent).data);
		render();
	});
	source.addEventListener("invite", event => received(JSON.parse((event as MessageEvent).data)));
	// 告诉好友我在哪儿；只在变化时发
	let last = "";
	setInterval(() => {
		const where = whereAmI();
		if (where === last || source.readyState !== 1) return;
		last = where;
		request("/account/where", { where }).catch(() => (last = ""));
		if (panel!.classList.contains("open")) render();
	}, 1500);
	window.addEventListener("pagehide", () => source.close());
	enterInvitedRoom();
}

async function invite(friend: Friend, say: (text: string, good?: boolean) => void): Promise<void> {
	const room = openRoom();
	if (!room) return say("现在不在等人的房间里");
	try {
		await request("/account/invite", { to: friend.id, room });
		say(`已邀请 ${friend.nickname}`, true);
	} catch (error) {
		say((error as Error).message);
	}
}

/** 收到邀请：屏幕上方的提示条，30 秒后自动消失 */
function received({ from, room }: { from: Friend; room: string }): void {
	document.getElementById("noname-invite")?.remove();
	const bar = element("div", { id: "noname-invite", className: "ng-panel" }), image = element("img", { src: avatarOf(from.avatar), alt: "" });
	const timer = setTimeout(() => bar.remove(), 30_000), done = () => (clearTimeout(timer), bar.remove());
	bar.setAttribute("role", "alertdialog");
	bar.append(
		image,
		element("p", {}, element("b", { textContent: from.nickname }), " 邀请你进入房间"),
		element("button", { type: "button", className: "ng-btn small primary", textContent: "进入", onclick: () => (done(), goTo(room)) }),
		element("button", { type: "button", className: "ng-btn small", textContent: "忽略", onclick: done })
	);
	for (const type of ["click", "touchend", "touchstart", "pointerdown", "mousedown"]) bar.addEventListener(type, event => event.stopPropagation(), { passive: true });
	document.body.append(bar);
}

function goTo(room: string): void {
	const { game, _status } = engine;
	if (openRoom() === room) return;
	// 已经在大厅里：直接进
	if (game.onlinehall && enter(room)) return;
	const busy = _status.gameStarted && !_status.over ? "离开现在的对局" : openRoom() ? "离开现在的房间" : "";
	if (busy && !confirm(`进入好友的房间要${busy}，确定吗？`)) return;
	// 在别处：回到大厅再进。清掉“回到原房间”的记录，免得先回了旧房间
	sessionStorage.setItem(JOIN_FLAG, JSON.stringify({ room, until: Date.now() + 60_000 }));
	for (const key of ["tmp_owner_roomId", "tmp_user_roomId", "reconnect_info"]) game.saveConfig(key);
	setTimeout(() => (location.href = "/"), 150);
}
function enter(room: string): boolean {
	const { game, ui, lib, get, _status } = engine, row = ui.rooms?.find((r: any) => r.key === room);
	if (row) {
		_status.clicked = false;
		ui.click.connectroom.call(row);
	} else if (!_status.enteringroom) game.send("server", "enter", room, get.connectNickname(), lib.config.connect_avatar);
	return true;
}
function enterInvitedRoom(): void {
	let wanted: { room: string; until: number };
	try {
		wanted = JSON.parse(sessionStorage.getItem(JOIN_FLAG) ?? "");
	} catch {
		return;
	}
	sessionStorage.removeItem(JOIN_FLAG);
	const timer = setInterval(() => {
		if (Date.now() > wanted.until) return clearInterval(timer);
		const { game, ui } = engine;
		if (!game.onlinehall || !ui.rooms) return;
		clearInterval(timer);
		// 房间列表和身份核对先走完
		setTimeout(() => enter(wanted.room), 600);
	}, 200);
}

export const friendsEnabled = (): boolean => !!localStorage.getItem(ACCOUNT_FLAG);
export function toggleFriends(open = !panel?.classList.contains("open")): void {
	if (!panel) return;
	panel.classList.toggle("open", open);
	panel.inert = !open;
	if (open) panel.dispatchEvent(new Event("noname-refresh"));
}
/** 在某个按钮上显示未处理的好友申请数 */
export function friendBadge(node: HTMLElement): void {
	const badge = element("b", { className: "ng-chat-unread", textContent: state.incoming.length ? String(state.incoming.length) : "" });
	node.append(badge);
	badges.add(badge);
}
