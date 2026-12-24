/**
 * 大厅：模式选择页和联机大厅共用一套框架——左上角头像和昵称，中间大卡片或房间列表，右下角武将、卡牌、好友。
 * 进入模式、进房间、创建房间仍走引擎原来的函数。
 */
import { ACCOUNT_FLAG } from "./account-keys.ts";
import { friendBadge, friendsEnabled, startFriends, toggleFriends } from "./friends.ts";
import { avatarOf, chooseAvatar, openGallery, useEngine } from "./gallery.ts";

interface Engine {
	lib: any;
	game: any;
	ui: any;
	get: any;
	_status: any;
}

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) => {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
};
/** 点击别漏到下面的牌桌，引擎会当成别的操作 */
const contain = <T extends HTMLElement>(node: T): T => {
	for (const type of ["click", "touchend", "touchstart", "pointerdown", "mousedown"]) node.addEventListener(type, event => event.stopPropagation(), { passive: true });
	return node;
};

let account: { name: string; role: string } | null = null;

/** 左上角：头像、昵称 */
function profile({ lib, game }: Engine): HTMLElement {
	const image = element("img", { alt: "" }), nickname = element("b"), note = element("small", { textContent: account ? `账号：${account.name}` : "" });
	const update = () => {
		image.src = avatarOf(lib.config.connect_avatar ?? "caocao");
		nickname.textContent = lib.config.connect_nickname || "无名玩家";
	};
	image.onerror = () => (image.src = `${lib.assetURL}image/character/default_silhouette_male.jpg`);
	update();
	document.addEventListener("noname-profile", update);
	if (!account && localStorage.getItem(ACCOUNT_FLAG))
		fetch("/account/whoami")
			.then(r => (r.ok ? r.json() : null))
			.then(value => value && ((account = value), (note.textContent = `账号：${value.name}${value.role === "admin" ? "（管理员）" : ""}`)))
			.catch(() => {});
	const rename = () => {
		const input = element("input", { value: lib.config.connect_nickname ?? "", maxLength: 12, required: true }), box = element("dialog", { className: "ng-rename ng-panel" });
		input.addEventListener("keydown", event => event.stopPropagation());
		const form = element("form", { method: "dialog" }, element("label", { className: "ng-field" }, "昵称（联机时别人看到的名字）", input), element("div", { className: "ng-actions" }, element("button", { type: "button", className: "ng-btn small", textContent: "取消", onclick: () => box.close() }), element("button", { className: "ng-btn small primary", textContent: "保存" })));
		form.onsubmit = () => {
			const name = input.value.trim();
			if (!name) return;
			game.saveConfig("connect_nickname", name);
			game.saveConfig("connect_nickname", name, "connect");
			if (game.onlinehall) game.send("server", "changeAvatar", name, lib.config.connect_avatar);
			document.dispatchEvent(new CustomEvent("noname-profile"));
		};
		box.onclose = () => box.remove();
		box.append(form);
		contain(box);
		document.body.append(box);
		box.showModal();
	};
	return element("header", { className: "ng-profile" }, element("button", { type: "button", className: "ng-portrait", title: "换头像", onclick: chooseAvatar }, image), element("button", { type: "button", className: "ng-nickname", title: "改昵称", onclick: rename }, nickname, note));
}

/** 右下角的圆形按钮 */
function dock(items: { text: string; icon: string; act: () => void; badge?: boolean }[]): HTMLElement {
	return element(
		"nav",
		{ className: "ng-dock" },
		...items.map(({ text, icon, act, badge }) => {
			const node = element("button", { type: "button", onclick: act }, element("img", { src: `/online/art/${icon}.svg`, alt: "" }), element("span", { textContent: text }));
			if (badge) friendBadge(node);
			return node;
		})
	);
}
const friendItem = () => (friendsEnabled() ? [{ text: "好友", icon: "friends", act: () => toggleFriends(), badge: true }] : []);

/** 主要的模式用大卡片。art 是武将图，note 是一句说明 */
const FEATURED: Record<string, { title: string; note: string; art: string }> = {
	connect: { title: "联机大厅", note: "和朋友一起玩", art: "re_zhaoyun" },
	identity: { title: "身份场", note: "主忠反内", art: "re_caocao" },
	doudizhu: { title: "斗地主", note: "三人对局", art: "re_dongzhuo" },
	guozhan: { title: "国战", note: "暗将对决", art: "re_sunquan" },
	versus: { title: "对决", note: "二对二、四对四", art: "re_lvbu" },
};

/** 模式选择页。引擎补丁 E16 调用；choose 是引擎原来的“选中某个模式” */
export function mountHome(value: Engine, root: HTMLElement, choose: (mode: string, node: HTMLElement) => void): boolean {
	const { lib, get } = value;
	useEngine(value);
	startFriends(value);
	const title = (mode: string) => FEATURED[mode]?.title ?? get.translation(mode);
	let chosen = false;
	const card = (mode: string, big: boolean) => {
		const { note = "", art = "" } = FEATURED[mode] ?? {}, info = lib.mode[mode], stock = lib.config.all.stockmode.includes(mode);
		const small = stock ? `${lib.assetURL}image/splash/style1/${mode}.jpg` : lib.init.parseResourceAddress(info.splash).href;
		const image = element("img", { src: big ? `${lib.assetURL}image/character/${art}.jpg` : small, alt: "", draggable: false });
		image.onerror = () => ((image.onerror = null), (image.src = `${lib.assetURL}image/splash/style2/${mode}.jpg`));
		const node = element("button", { type: "button", className: `ng-mode ${big ? "big" : ""}` }, image, element("span", {}, title(mode), ...(big && note ? [element("small", { textContent: note })] : [])));
		node.dataset.mode = mode;
		node.onclick = () => {
			if (chosen) return;
			chosen = true;
			node.classList.add("chosen");
			// 大厅地址已经设好，直接连接（mode/connect.js 的补丁 E4）
			if (mode === "connect" && localStorage.getItem(ACCOUNT_FLAG)) sessionStorage.setItem("noname_online_rejoin", "1");
			// 引擎接下来会等一个 div 的过渡动画
			const stub = document.createElement("div");
			stub.hidden = true;
			root.append(stub);
			choose(mode, stub);
		};
		return node;
	};
	const modes: string[] = lib.config.all.mode.filter((mode: string) => lib.config.all.stockmode.includes(mode) || lib.mode[mode]?.splash), featured = Object.keys(FEATURED).filter(mode => modes.includes(mode)), others = modes.filter(mode => !featured.includes(mode));
	const home = contain(
		element(
			"section",
			{ id: "noname-home" },
			profile(value),
			element("main", { className: "ng-modes" }, ...featured.map(mode => card(mode, true))),
			element("div", { className: "ng-more" }, ...others.map(mode => card(mode, false))),
			dock([{ text: "武将", icon: "robe", act: () => openGallery({ kind: "character", title: "武将图鉴" }) }, ...friendItem()])
		)
	);
	root.classList.add("ng-splash");
	root.append(home);
	return true;
}

/** 联机大厅。引擎补丁 E16 在建好房间列表后调用 */
export function dressHall(value: Engine): void {
	const { lib, ui } = value, base: HTMLElement = ui.roombase;
	useEngine(value);
	startFriends(value);
	document.getElementById("noname-hall")?.remove();
	const empty = element("p", { className: "ng-hall-empty", textContent: "还没有房间，点下面的“创建房间”开一局" });
	const hall = element(
		"section",
		{ id: "noname-hall" },
		contain(profile(value)),
		element("h2", { className: "ng-title", textContent: "联机大厅" }),
		empty,
		contain(
			dock([
				{ text: "武将", icon: "robe", act: () => openGallery({ kind: "character", title: "武将图鉴" }) },
				{ text: "卡牌", icon: "cards", act: () => openGallery({ kind: "card", title: "卡牌图鉴" }) },
				...friendItem(),
			])
		)
	);
	ui.window.append(hall);
	base.classList.add("ng-roombase");

	// 引擎把一间房写成一长串文字，拆开排成一行：房主、模式、状态、人数
	const dress = () => {
		const rows = [...base.querySelectorAll<any>(".popup.text.pointerdiv")];
		empty.hidden = rows.length > 0;
		for (const row of rows) {
			const line = row.firstElementChild ?? row, text: string = line.textContent;
			if (!text || line.querySelector(".ng-room")) continue;
			const owner = text.match(/\((.*) 的房间\)/)?.[1] ?? "", mode = text.match(/^(.*?) 模式/)?.[1]?.trim() ?? "", count = text.match(/人数：(\d+\/\d+)/)?.[1] ?? "", playing = text.includes("游戏中"), packs = text.match(/【(.*)】/)?.[1] ?? "";
			if (!owner) continue;
			line.replaceChildren(element("div", { className: "ng-room" + (playing ? " playing" : "") }, element("b", { textContent: `${owner} 的房间` }), element("span", { textContent: mode }), element("span", { className: "ng-room-packs", textContent: packs }), element("span", { className: "ng-room-state", textContent: playing ? "对局中" : "等人中" }), element("strong", { textContent: count })));
		}
	};
	dress();
	new MutationObserver(dress).observe(base, { childList: true, subtree: true, characterData: true });
	// 这个按钮在大厅里的作用是回到模式选择
	setTimeout(() => ui.exitroom && ui.rooms && (ui.exitroom.textContent = "选择模式"), 0);
}
