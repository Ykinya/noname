/**
 * 聊天面板：占屏幕右侧一条，半透明，点“聊天”打开、再点关闭。聊天内容、表情和快捷语音仍用引擎的发送方式，
 * 所以和用旧界面的玩家可以互相看到。
 */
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

/** 引擎补丁 E15 在创建“聊天”按钮时调用。button 是工具条上的按钮 */
export function chatPanel({ lib, game, ui, get, _status }: Engine, button: HTMLElement & { _poppedfunc?: () => null }): void {
	document.getElementById("noname-chat")?.remove();
	const list = element("div", { className: "ng-chat-list" });
	const input = element("input", { type: "text", className: "ng-chat-input", placeholder: "说点什么，回车发送", maxLength: 80, autocomplete: "off", enterKeyHint: "send" });
	const tray = element("div", { className: "ng-chat-tray" }), tabs = element("div", { className: "ng-chat-tabs" });
	const closeButton = element("button", { type: "button", className: "ng-btn small", textContent: "收起" });
	const panel = element("aside", { id: "noname-chat", className: "ng-chat" }, element("header", {}, element("h2", { className: "ng-title", textContent: "聊天" }), closeButton), list, element("form", { className: "ng-chat-form" }, input, element("button", { className: "ng-btn small primary", textContent: "发送" })), tabs, tray);
	panel.setAttribute("aria-label", "聊天");
	panel.inert = true;

	// ── 收消息 ──
	let unread = 0;
	const badge = element("b", { className: "ng-chat-unread" });
	button.classList.add("ng-chat-button");
	button.append(badge);
	const opened = () => panel.classList.contains("open");
	const add = ([name, text]: [string, string]) => {
		list.querySelector(".ng-chat-empty")?.remove();
		// 电脑控制的角色没有昵称，引擎会显示成 [null]
		const who = String(name ?? "").replace(/\[(null|undefined|)\]$/, ""), row = element("p");
		row.innerHTML = `<b></b><span></span>`;
		row.firstElementChild!.innerHTML = who;
		// 表情图和引擎的彩色文字是 HTML；别人说的话已由引擎转义
		row.lastElementChild!.innerHTML = String(text ?? "");
		const bottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
		list.append(row);
		while (list.childElementCount > 200) list.firstElementChild!.remove();
		if (bottom) list.scrollTop = list.scrollHeight;
	};
	const receive = Object.assign(
		(info: [string, string]) => {
			add(info);
			if (!opened()) badge.textContent = ++unread > 9 ? "9+" : String(unread);
		},
		{ _origin: panel }
	);
	if (lib.chatHistory.length) lib.chatHistory.slice(-200).forEach(add);
	else list.append(element("p", { className: "ng-chat-empty", textContent: "还没有人说话" }));
	_status.addChatEntry = receive;

	// ── 发消息：和引擎原来的做法一致 ──
	const speaker = () => game.me ?? (game.online ? game.connectPlayers?.find((p: any) => p.playerid === game.onlineID) : game.connectPlayers?.[0]);
	const say = (text: string) => {
		const player = speaker();
		if (!player || !text) return;
		if (get.is.banWords(text)) player.say(text);
		else if (game.online) game.send("chat", game.onlineID, text);
		else player.chat(text);
	};
	const emotion = (pack: string, id: string) => {
		const player = speaker();
		if (!player) return;
		if (game.online) game.send("emotion", game.onlineID, pack, id);
		else player.emotion(pack, id);
	};
	panel.querySelector("form")!.onsubmit = event => {
		event.preventDefault();
		say(input.value.trim());
		input.value = "";
	};
	// 不让游戏的快捷键抢走输入
	input.addEventListener("keydown", event => {
		event.stopPropagation();
		if (event.key === "Escape") toggle(false);
	});

	// ── 快捷语音和表情 ──
	const pick = (image: string, label: string, act: () => void) => {
		const node = element("button", { type: "button", title: label, onclick: act }, element("img", { src: image, alt: label, loading: "lazy" }));
		return node;
	};
	const root = `${lib.assetURL}image/emotion/`;
	const views: Record<string, () => (Node | string)[]> = {
		快捷语音: () => lib.quickVoice.map((text: string) => element("button", { type: "button", className: "ng-chat-voice", textContent: text, onclick: () => say(text) })),
		表情: () => Object.keys(_status.emotion_cache ?? {}).map(pack => pick(`${root}${pack}/1.gif`, get.translation(pack), () => show(pack))),
	};
	const show = (name: string) => {
		const items = views[name]?.() ?? [element("button", { type: "button", className: "ng-chat-voice", textContent: "‹ 其他表情", onclick: () => show("表情") }), ...(_status.emotion_cache[name] ?? []).map((file: string) => pick(`${root}${name}/${file}`, "", () => emotion(name, file)))];
		tray.replaceChildren(...items);
		tray.scrollTop = 0;
		for (const tab of tabs.children) tab.setAttribute("aria-pressed", String(tab.textContent === (views[name] ? name : "表情")));
	};
	tabs.append(...Object.keys(views).map(name => element("button", { type: "button", textContent: name, onclick: () => show(name) })));

	// ── 开关 ──
	const toggle = (open = !opened()) => {
		panel.classList.toggle("open", open);
		panel.inert = !open;
		button.classList.toggle("glow", open);
		if (!open) return input.blur();
		if (!tray.childElementCount) show("快捷语音");
		unread = 0;
		badge.textContent = "";
		list.scrollTop = list.scrollHeight;
		// 手机上自动弹出键盘会挡住牌桌
		if (!lib.config.touchscreen) input.focus({ preventScroll: true });
	};
	closeButton.onclick = () => toggle(false);
	button.addEventListener("click", () => toggle());
	// 引擎的滑动手势也能打开它
	button._poppedfunc = () => (toggle(true), null);
	ui.window.append(panel);
}
