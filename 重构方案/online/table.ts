/**
 * 牌桌上的按钮：“记录”“整理手牌”放到自己手牌的左上角；右侧菜单里有“托管”时，左上角不再重复放一个。
 */
/** 各套皮肤右上角的菜单按钮，里面都有“托管” */
const MENU = "img[src$='CD/button3.png'], img[src$='CD/hs_caidan.png'], img[src$='CD/codecaidan.png'], img[src$='CD/new_button3.png'], img[src$='lbtn/shousha/button.png'], .caidanbutton";

export function arrangeTable({ game, ui, _status }: any): void {
	document.getElementById("noname-hand-tools")?.remove();
	const tools = document.createElement("div");
	tools.id = "noname-hand-tools";
	ui.arena.append(tools);
	const arrange = () => {
		ui.window.classList.toggle("ng-has-menu", !!document.querySelector(MENU));
		// 单机时这个按钮是“暂停”，留在工具条上
		const history = _status.connectMode && ui.pause?.textContent === "记录" ? ui.pause : null;
		for (const node of [history, ui.sortCard]) if (node && node.parentNode !== tools) tools.append(node);
		// 有手牌区时才显示
		tools.classList.toggle("shown", !!game.me && !_status.over && (!!_status.gameStarted || game.phaseNumber > 0));
	};
	arrange();
	setInterval(arrange, 700);
}
