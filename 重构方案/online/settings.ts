/**
 * 设置界面的外壳：右上角的按钮、全屏页面、搜索、账号页。
 * 几百个设置项本身和它们的逻辑仍由引擎创建，这里只负责摆放和查找，所以引擎或扩展新增的设置会自动出现。
 */
import { ACCOUNT_FLAG } from "./account-keys.ts";
import "./mobile.ts";
import { friendBadge, friendsEnabled, startFriends, toggleFriends } from "./friends.ts";
import { chooseAvatar, useEngine } from "./gallery.ts";
import { enlargePictures, joinSections, scrollTo } from "./sections.ts";
import { arrangeTable } from "./table.ts";
import { choiceSetting, clampChoices, HAND_CHANGES, MOST } from "./house.ts";
import { startShell } from "./shell.ts";
import { warmUp } from "./warm.ts";

interface Engine {
	lib: any;
	game: any;
	ui: any;
	get: any;
	_status: any;
}
interface Row {
	name: string;
	group: string;
	tab: string;
	node: HTMLElement;
	nav: HTMLElement;
}

const ACCOUNT_TAB = "账号";
const GEAR = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 2.8h3.4l.5 2.7 1.7.7 2.3-1.6 2.4 2.4-1.6 2.3.7 1.7 2.7.5v3.4l-2.7.5-.7 1.7 1.6 2.3-2.4 2.4-2.3-1.6-1.7.7-.5 2.7h-3.4l-.5-2.7-1.7-.7-2.3 1.6L3.4 19.400l1.600-2.300-.7-1.700-2.700-.5v-3.400l2.700-.5.7-1.700L3.400 7l2.400-2.400 2.300 1.600 1.700-.7z"/><circle cx="12" cy="13" r="3.300"/></svg>`;

// 暗色扩展（Dark Reader 等）会把本来就是深色的界面再改一遍：背景变黑、按钮变白。这是它约定的“不要改这个网页”的标记
if (!document.querySelector('meta[name="darkreader-lock"]')) document.head.append(Object.assign(document.createElement("meta"), { name: "darkreader-lock" }));
for (const name of ["theme", "buttons", "settings", "mobile", "table", "gallery", "home", "shell"]) {
	const link = document.createElement("link");
	link.rel = "stylesheet";
	link.href = `/online/${name}.css`;
	document.head.append(link);
}

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) => {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
};
const plain = (html: unknown) => {
	const node = document.createElement("div");
	node.innerHTML = String(html ?? "");
	return (node.textContent ?? "").replace(/\s+/g, " ").trim();
};

/** 启用了账号的网站多一个“账号”标签 */
export const settingsTabs = (tabs: string[]): string[] => (localStorage.getItem(ACCOUNT_FLAG) ? [...tabs, ACCOUNT_TAB] : tabs);

/** 选将数量：减、输入、加。引擎只有开关和下拉框，所以把它建好的开关换掉 */
function choiceStepper(node: any, lord: boolean): void {
	const { config } = node._link;
	const input = element("input", { type: "number", className: "ng-number", min: "5", max: String(MOST), step: "1", inputMode: "numeric", value: String(clampChoices(config.init, lord)) });
	input.setAttribute("aria-label", config.name);
	const save = (value: unknown) => {
		const count = clampChoices(value, lord);
		input.value = String(count);
		less.disabled = count === 5;
		more.disabled = count === MOST;
		if (count === config.init) return;
		config.init = count;
		config.onclick.call(node, count);
	};
	// 每按一次到下一个整五，想要别的数直接输入
	const step = (sign: number) => () => save((sign > 0 ? Math.floor(Number(input.value) / 5) + 1 : Math.ceil(Number(input.value) / 5) - 1) * 5);
	const less = element("button", { type: "button", className: "ng-btn small", textContent: "−", title: "减少", onclick: step(-1) });
	const more = element("button", { type: "button", className: "ng-btn small", textContent: "+", title: "增加", onclick: step(1) });
	input.addEventListener("change", () => save(input.value));
	input.addEventListener("keydown", event => {
		event.stopPropagation(); // 不让游戏的快捷键抢走输入
		if (event.key === "Enter") input.blur();
	});
	const box = element("span", { className: "ng-stepper" }, less, input, more);
	// 引擎给整行绑了“点一下就切换”，不让它收到
	for (const type of ["click", "touchend"]) {
		node.addEventListener(type, (event: Event) => event.target === node && event.stopImmediatePropagation(), true);
		box.addEventListener(type, event => event.stopPropagation());
	}
	node.classList.remove("toggle", "on");
	node.lastElementChild.replaceWith(box);
	save(input.value);
}

/** 引擎建好菜单后调用。connect：这是联机开房时的“房间设置” */
export function dressMenu({ lib, game, ui, get, _status }: Engine, container: HTMLElement, menu: HTMLElement, pages: HTMLElement[], startButton: HTMLElement, connect: boolean): void {
	// 引擎的按钮在触屏模式下只认触摸。不冒泡：引擎在整个页面上的触摸处理需要真实的触点
	const press = (node: HTMLElement) => node.dispatchEvent(lib.config.touchscreen ? new Event("touchend") : new MouseEvent("click"));
	const openTab: (tab: string) => void = ui.click.menuTab;
	const close = () => {
		if (!container.classList.contains("hidden")) connect ? ui.click.connectMenu() : ui.click.configMenu();
	};
	container.classList.add("ng-full");
	useEngine({ lib, game, ui, get, _status });
	// 换成了“选将数量”和手气卡（house.ts），引擎原来的几项不再显示，免得改了没有作用
	const fixed = connect ? /^connect_(choice_(zhu|zhong|fan|nei|commoner|num)|change_card)$/ : /^(choice_(zhu|zhong|fan|nei|commoner|num)|change_card)$/;
	const tidy = () => {
		for (const node of pages[0].querySelectorAll<any>(".config:not(.ng-seen)")) {
			node.classList.add("ng-seen");
			const name = node._link?.config?._name, choice = choiceSetting(name);
			if (choice) choiceStepper(node, choice.lord);
			else if (fixed.test(name)) node.classList.add("ng-gone");
		}
	};
	tidy();
	new MutationObserver(tidy).observe(pages[0], { childList: true, subtree: true });
	// 各页的内容这时还没建完，等这一轮建完再重新排
	const jumps: ((nav: HTMLElement) => void)[] = [];
	setTimeout(() => {
		if (!connect) {
			jumps[0] = joinSections(pages[0], { action: { label: nav => (nav.mode === lib.config.mode ? "重新开始" : "开始"), run: () => press(startButton) } });
			jumps[1] = joinSections(pages[1]);
			jumps[4] = joinSections(pages[4], { apart: nav => nav.mode === "create" || nav.mode === "get" });
			container.classList.add("ng-joined");
		}
		enlargePictures(pages[connect ? 1 : 2], "character", !!lib.config.touchscreen);
		enlargePictures(pages[connect ? 2 : 3], "card", !!lib.config.touchscreen);
	}, 0);
	// 联机头像：直接打开全部武将来选，不用打字
	const isAvatar = (target: EventTarget | null) => (target as HTMLElement | null)?.closest?.<any>(".config")?._link?.config?._name === "connect_avatar";
	for (const type of ["pointerdown", "mousedown", "touchstart", "focusin"]) menu.addEventListener(type, event => isAvatar(event.target) && (event.stopPropagation(), type !== "touchstart" && event.preventDefault()), true);
	for (const type of ["click", "touchend"])
		menu.addEventListener(
			type,
			event => {
				if (!isAvatar(event.target)) return;
				event.stopPropagation();
				event.preventDefault();
				chooseAvatar();
			},
			true
		);
	document.addEventListener("noname-profile", () => {
		for (const node of menu.querySelectorAll<any>(".config")) if (node._link?.config?._name === "connect_avatar") node.lastElementChild.textContent = plain(lib.translate[lib.config.connect_avatar]);
	});

	const title = element("h1", { className: "ng-title ng-settings-title", textContent: connect ? "房间设置" : "设置" });
	if (connect) title.append(element("small", { textContent: `开局可换 ${HAND_CHANGES} 次手牌` }));
	const closeButton = element("button", { type: "button", className: "ng-btn small ng-settings-close", textContent: "关闭", onclick: close });
	const search = element("input", { type: "search", className: "ng-settings-search", placeholder: "搜索设置", autocomplete: "off", spellcheck: false });
	const found = element("div", { className: "ng-settings-found", hidden: true });
	menu.append(title, search, closeButton, found);

	// 引擎在圆按钮里写“启”“设”两个字，看不出是做什么的
	const label = () => (startButton.dataset.label = startButton.textContent === "设" ? "应用设置" : connect ? "创建房间" : "开始游戏");
	label();
	new MutationObserver(label).observe(startButton, { childList: true, characterData: true, subtree: true });

	// ── 搜索 ──
	let rows: Row[] | null = null;
	const collect = (): Row[] => {
		const names = [...menu.querySelectorAll<HTMLElement>(".menu-tab > div")].map(tab => tab.textContent ?? ""), result: Row[] = [];
		// 前面几页是“分类 → 一条条设置”的结构；武将、卡牌等页面不是
		for (const [i, page] of pages.slice(0, connect ? 1 : 2).entries())
			for (const nav of page.querySelectorAll<any>(".left.pane > .menubutton")) {
				if (!nav.link) nav._initLink?.();
				for (const node of nav.link?.querySelectorAll(".config") ?? []) {
					const name = plain(node._link?.config?.name);
					if (name) result.push({ name, group: plain(nav.innerHTML), tab: names[i], node, nav });
				}
			}
		return result;
	};
	const jump = ({ tab, nav, node }: Row) => {
		found.hidden = true;
		openTab(tab);
		const join = jumps[pages.findIndex(page => page.contains(nav))];
		if (join) join(nav);
		else if (!nav.classList.contains("active")) press(nav);
		const page = node.parentElement as any;
		if (node.classList.contains("auto-hide") && !page.classList.contains("expanded")) page.morenodes?._onclick.call(page.morenodes, "expand");
		// 收在“自动发动”“双将禁配”里的：展开它所在的那一组
		if (node.style.display === "none") {
			let head = node.previousElementSibling as HTMLElement | null;
			while (head && !head.classList.contains("more")) head = head.previousElementSibling as HTMLElement | null;
			if (head) press(head);
		}
		for (const old of menu.querySelectorAll(".ng-found")) old.classList.remove("ng-found");
		node.classList.add("ng-found");
		scrollTo(node, "center");
	};
	const refresh = () => {
		const words = search.value.trim().toLowerCase();
		found.hidden = !words;
		if (!words) return;
		rows ??= collect();
		const matches = rows.filter(row => `${row.name} ${row.group}`.toLowerCase().includes(words)).slice(0, 40);
		found.replaceChildren(...(matches.length ? matches.map(row => element("button", { type: "button", onclick: () => jump(row) }, row.name, element("small", { textContent: `${row.tab} · ${row.group}` }))) : [element("p", { textContent: "没有找到这个设置" })]));
	};
	search.addEventListener("input", refresh);
	search.addEventListener("focus", refresh);
	// 不让游戏的快捷键抢走输入
	search.addEventListener("keydown", event => {
		event.stopPropagation();
		if (event.key === "Enter") (found.querySelector("button") as HTMLElement | null)?.click();
		if (event.key === "Escape") search.value ? ((search.value = ""), refresh()) : close();
	});
	menu.addEventListener("pointerdown", event => {
		if (!found.contains(event.target as Node) && event.target !== search) found.hidden = true;
	});
	document.addEventListener("keydown", event => {
		if (event.key === "Escape" && ui.window?.contains(container)) close();
	});
	if (connect) return;
	// 菜单建好说明游戏已经载入完，可以趁大厅里空闲预取素材。牌局进行中不抢带宽
	arrangeTable({ lib, game, ui, _status });
	startFriends({ lib, game, ui, get, _status });
	if (friendsEnabled()) {
		const node: HTMLElement = ui.create.system("邀请好友", null, true);
		node.id = "friendsbutton";
		node.addEventListener("click", () => toggleFriends());
		// 大厅和主界面右下角有“好友”，这里只在房间里等人时出现，用来邀请
		const show = () => (node.style.display = _status.waitingForPlayer && !_status.gameStarted ? "" : "none");
		show();
		setInterval(show, 500);
		friendBadge(node);
	}
	startShell({ lib, game, ui, get, _status });
	warmUp(() => !!_status.gameStarted && !_status.over);

	// ── 右上角的按钮 ──
	document.getElementById("noname-settings-button")?.remove();
	const toggle = () => {
		container.classList.contains("hidden") ? ui.click.config() : close();
		// 引擎留了一个“刚点过”的标记等自己的外层来清；这个按钮不经过那里，不清掉的话下一次点按会被吞掉
		_status.clicked = false;
	};
	const button = element("button", { type: "button", id: "noname-settings-button", title: "设置", onclick: toggle });
	button.innerHTML = `${GEAR}<span>设置</span>`;
	button.setAttribute("aria-label", "设置");
	ui.window.append(button);
	ui.window.classList.add("ng-has-settings");

	const tab = [...menu.querySelectorAll<HTMLElement>(".menu-tab > div")].findIndex(node => node.textContent === ACCOUNT_TAB);
	if (tab >= 0) accountPage(pages[tab], { game, lib });
}

// ── 账号页 ──
interface AccountTools {
	game: any;
	lib: any;
}
async function request(path: string, body?: unknown): Promise<any> {
	const response = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", "X-Noname": "1" }, body: JSON.stringify(body) }).catch(() => null);
	if (!response) throw new Error("连不上服务器，请检查网络");
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(data.error ?? "服务器没有响应");
	return data;
}

function accountPage(page: HTMLElement, { game, lib }: AccountTools): void {
	page.classList.add("ng-account");
	const field = (text: string, props: Partial<HTMLInputElement>) => {
		const input = element("input", props);
		input.addEventListener("keydown", event => event.stopPropagation());
		return { input, node: element("label", { className: "ng-field" }, text, input) };
	};
	const say = (node: HTMLElement, text: string, good = false) => ((node.textContent = text), node.classList.toggle("good", good));

	const who = element("p", { className: "ng-account-name", textContent: "正在读取……" }), links = element("div", { className: "ng-actions" });
	const nickname = field("昵称（联机时别人看到的名字）", { value: lib.config.connect_nickname ?? "", maxLength: 12 }), nameNote = element("div", { className: "ng-error" });
	const nameForm = element("form", { className: "ng-panel" }, element("h2", { className: "ng-title", textContent: "玩家信息" }), nickname.node, nameNote);
	const avatar = element("button", { type: "button", className: "ng-btn small", textContent: "换头像", onclick: chooseAvatar });
	nameForm.append(element("div", { className: "ng-actions" }, avatar, element("button", { className: "ng-btn small primary", textContent: "保存昵称" })));
	nameForm.onsubmit = event => {
		event.preventDefault();
		const name = nickname.input.value.trim();
		if (!name) return say(nameNote, "昵称不能为空");
		game.saveConfig("connect_nickname", name);
		game.saveConfig("connect_nickname", name, "connect");
		if (game.onlinehall) game.send("server", "changeAvatar", name, lib.config.connect_avatar);
		document.dispatchEvent(new CustomEvent("noname-profile"));
		say(nameNote, "已保存", true);
	};

	const current = field("原来的密码", { type: "password", autocomplete: "current-password", required: true });
	const next = field("新密码（6 位以上）", { type: "password", autocomplete: "new-password", required: true, minLength: 6, maxLength: 100 });
	const again = field("再输一次新密码", { type: "password", autocomplete: "new-password", required: true });
	const passwordNote = element("div", { className: "ng-error" });
	const passwordForm = element("form", { className: "ng-panel" }, element("h2", { className: "ng-title", textContent: "修改密码" }), current.node, next.node, again.node, passwordNote, element("div", { className: "ng-actions" }, element("button", { className: "ng-btn small primary", textContent: "修改密码" })));
	passwordForm.onsubmit = async event => {
		event.preventDefault();
		if (next.input.value !== again.input.value) return void say(passwordNote, "两次输入的新密码不一样");
		try {
			await request("/account/password", { current: current.input.value, next: next.input.value });
			passwordForm.reset();
			say(passwordNote, "已修改，其他设备需要重新登录", true);
		} catch (error) {
			say(passwordNote, (error as Error).message);
		}
	};

	links.append(element("button", { type: "button", className: "ng-btn small", textContent: "退出登录", onclick: async () => {
		if (!confirm("退出登录？设置已经存在账号里，下次登录会自动载入。")) return;
		try {
			await request("/account/logout", {});
			location.href = "/login";
		} catch (error) {
			alert((error as Error).message);
		}
	} }));
	request("/account/whoami").then(
		({ name, role }) => {
			who.textContent = `账号：${name}${role === "admin" ? "（管理员）" : ""}`;
			if (role === "admin") links.prepend(element("button", { type: "button", className: "ng-btn small primary", textContent: "管理后台", onclick: () => (location.href = "/admin") }));
		},
		error => (who.textContent = error.message)
	);
	page.replaceChildren(element("div", { className: "ng-account-body" }, element("section", { className: "ng-panel" }, who, element("p", { textContent: "昵称、头像、背景和各项设置都存在账号里，换一台设备登录会自动载入。" }), links), nameForm, passwordForm));
}
