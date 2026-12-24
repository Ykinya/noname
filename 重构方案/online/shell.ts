/** 在哪个界面都有的两个按钮：左上角“主界面”，右上角“？”（问题反馈） */
import { REJOIN_FLAG } from "./client.ts";
import { feedbackEnabled, openFeedback, watchErrors } from "./feedback.ts";

interface Engine {
	lib: any;
	game: any;
	ui: any;
	get: any;
	_status: any;
}

const HOUSE = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M3.500 11.500 12 4l8.500 7.500"/><path d="M6 10v9.500h12V10"/><path d="M10 19.500V14h4v5.500"/></svg>`;
/** 两套皮肤自带的问号 */
const SKIN_HELP = "img[src$='wenhao.png']";

/** 页面内的询问。对局中不能用 confirm：它会卡住整个页面，房主卡住时所有人都得等 */
function ask(text: string): Promise<boolean> {
	return new Promise(resolve => {
		document.getElementById("noname-ask")?.remove();
		const box = Object.assign(document.createElement("dialog"), { id: "noname-ask", className: "ng-rename ng-panel" }), form = Object.assign(document.createElement("form"), { method: "dialog" }), row = Object.assign(document.createElement("div"), { className: "ng-actions" });
		for (const [value, label, kind] of [["no", "继续玩", ""], ["yes", "回主界面", "primary"]]) row.append(Object.assign(document.createElement("button"), { value, textContent: label, className: "ng-btn small " + kind }));
		form.append(Object.assign(document.createElement("p"), { textContent: text }), row);
		box.append(form);
		box.onclose = () => (box.remove(), resolve(box.returnValue === "yes"));
		for (const type of ["click", "touchend", "touchstart", "pointerdown", "mousedown", "keydown"]) box.addEventListener(type, event => event.stopPropagation(), { passive: true });
		document.body.append(box);
		box.showModal();
	});
}

/** 回到模式选择页（引擎自己的“返回模式选择”标记，见 noname/init/index.js） */
export async function goHome({ lib, game, _status }: Engine): Promise<void> {
	const playing = (_status.gameStarted || game.phaseNumber > 0) && !_status.over;
	if (playing) {
		const online = _status.connectMode;
		const text = game.observe ? "退出旁观，回到主界面？" : !online ? "这一局还没打完，回到主界面就不能继续了。确定回去吗？" : game.online ? "离开后由电脑代打。确定回到主界面吗？" : "你是房主，离开后这一局会直接结束。确定回到主界面吗？";
		if (!(await ask(text))) return;
	}
	// 不再记着原来的房间，免得下次进大厅又被带回去
	for (const key of ["tmp_owner_roomId", "tmp_user_roomId", "reconnect_info"]) if (lib.config[key] !== undefined) game.saveConfig(key);
	sessionStorage.removeItem(REJOIN_FLAG);
	sessionStorage.setItem("noname_return_to_mode_select", "true");
	game.reload();
}

export function homeButton(engine: Engine, id: string): HTMLButtonElement {
	const button = document.createElement("button");
	button.type = "button";
	button.id = id;
	button.className = "ng-home-button";
	button.title = "回到主界面";
	button.innerHTML = `${HOUSE}<span>主界面</span>`;
	button.addEventListener("click", () => {
		goHome(engine);
		// 引擎的“刚点过”标记不经过它的外层就不会清，会吞掉下一次点按
		engine._status.clicked = false;
	});
	for (const type of ["click", "touchend", "touchstart", "pointerdown", "mousedown"]) button.addEventListener(type, event => event.stopPropagation(), { passive: true });
	return button;
}

export function helpButton(engine: Engine): HTMLButtonElement {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "ng-help-button";
	button.title = "问题反馈";
	button.setAttribute("aria-label", "问题反馈");
	button.append(Object.assign(document.createElement("img"), { src: "/online/art/help.svg", alt: "" }));
	button.addEventListener("click", () => openFeedback(engine));
	for (const type of ["click", "touchend", "touchstart", "pointerdown", "mousedown"]) button.addEventListener(type, event => event.stopPropagation(), { passive: true });
	return button;
}

/** 进了某个模式（包括联机大厅）以后调用 */
export function startShell(engine: Engine): void {
	const { ui, game, _status } = engine;
	document.getElementById("noname-home-button")?.remove();
	document.getElementById("noname-help-button")?.remove();
	ui.window.append(homeButton(engine, "noname-home-button"));
	ui.window.classList.add("ng-has-home");
	if (!feedbackEnabled()) return;
	watchErrors();
	const help = helpButton(engine);
	help.id = "noname-help-button";
	ui.window.append(help);
	// 有的皮肤牌局里没有问号：放一个在工具条上
	const word: HTMLElement = ui.create.system("反馈", () => openFeedback(engine), true);
	const arrange = () => {
		const playing = _status.gameStarted || game.phaseNumber > 0, skin = !!document.querySelector(SKIN_HELP);
		help.hidden = playing || skin;
		word.style.display = playing && !skin ? "" : "none";
	};
	arrange();
	setInterval(arrange, 700);
	document.addEventListener(
		"click",
		event => {
			if (!(event.target as HTMLElement).matches?.(SKIN_HELP)) return;
			event.stopPropagation();
			event.preventDefault();
			openFeedback(engine);
		},
		true
	);
}
