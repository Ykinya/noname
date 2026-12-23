/**
 * @fileoverview 按钮和菜单在联机时的创建时机与行为，各套皮肤共用
 *
 * 联机时扩展由 lib.init.startBefore 启动，引擎不等它加载完就建好界面并删除 lib.arenaReady；
 * 进大厅、进房间时引擎还会清空 ui.arena。所以联机时要等真正开局（ui.create.me）再创建按钮，
 * 房主开局、成员开局、断线重连都会经过那里。单机仍走 lib.arenaReady，时机不变。
 */
import { record } from "../../../src/bridge/index.js";

export function createConnectParts(lib, game, ui, get, ai, _status) {
	const waiting = [];
	let built = false;
	let pileNumber = 0;

	/** 页面内的提示框。confirm/alert 会卡住整个页面，房主卡住时所有人都得等 */
	const ask = (text, okText, onOk) => {
		document.querySelector("#lbtn-ask")?.remove();
		const box = document.createElement("div");
		box.id = "lbtn-ask";
		box.style.cssText =
			"position:fixed;left:50%;top:40%;transform:translate(-50%,-50%);z-index:10000;box-sizing:border-box;width:320px;max-width:90%;padding:18px;border-radius:8px;background:rgba(30,24,18,.95);box-shadow:0 0 12px #000;color:#f0e2c4;font:16px/1.6 sans-serif;text-align:center;pointer-events:auto;";
		box.append(text);
		const row = document.createElement("div");
		row.style.cssText = "position:relative;display:flex;justify-content:center;gap:16px;margin-top:14px;";
		box.append(row);
		const button = (label, action) => {
			const node = document.createElement("button");
			node.textContent = label;
			node.style.cssText = "min-width:88px;padding:6px 14px;border:1px solid #a98c5b;border-radius:6px;background:#5a4327;color:#fff3d6;font:inherit;cursor:pointer;";
			node.addEventListener("click", () => {
				box.remove();
				action?.();
			});
			row.append(node);
		};
		if (onOk) button(okText, onOk);
		button(onOk ? "取消" : "知道了");
		// 不让点击穿透到牌桌
		for (const type of ["click", "mousedown", "mouseup", "touchstart", "touchend"]) box.addEventListener(type, e => e.stopPropagation());
		document.body.append(box);
	};

	return {
		/** 界面可以放按钮时执行 */
		whenArenaReady(callback) {
			if (!_status.connectMode) return void lib.arenaReady.push(callback);
			waiting.push(callback);
			// 模块加载得比开局还晚时，不会再等到 ui.create.me
			if (ui.me?.isConnected) setTimeout(() => this.buildConnectArena());
		},

		/** 联机开局：补上单机时在 ui.create.arena 里创建的部分，再执行等待中的回调 */
		buildConnectArena() {
			if (!_status.connectMode || built) return;
			built = true;
			this.replaceArenaInfo();

			const { updateRoundNumber } = ui;
			record(ui, "updateRoundNumber");
			// 成员本地没有牌堆，张数只能从房主的广播里得到
			ui.updateRoundNumber = function (round, pile) {
				updateRoundNumber.apply(this, arguments);
				pileNumber = pile;
				ui.cardRoundTime?.updateRoundCard();
				game.updateCardNum?.(pile);
				game.updateRoundNum?.();
			};

			for (const callback of waiting.splice(0)) callback();
		},

		pileCount: () => (game.online ? pileNumber : ui.cardPile.childNodes.length || 0),

		/** 模式设置：联机时以房间设置为准 */
		modeConfig: key => (_status.connectMode ? lib.configOL[key] : get.config(key)),

		/** 菜单“离开” */
		leaveGame(reload = () => window.location.reload()) {
			if (!_status.connectMode) return reload();
			if (_status.over) return ui.click.exit();
			const text = game.observe ? "确定退出旁观？" : game.online ? "离开后由电脑代打，确定离开？" : "你是房主，离开后这一局会直接结束，确定离开？";
			ask(text, "离开", () => ui.click.exit());
		},

		/** 菜单“投降”。联机时直接 game.over() 会替所有人结束牌局，要走引擎自己的投降流程 */
		surrender() {
			if (!_status.connectMode) return game.over();
			if (_status.over) return;
			if (!ui.giveup?.isConnected) return ask("现在还不能投降。要等到只剩你一人对抗其余玩家时才开放（斗地主的地主随时可以）。");
			ask("确定投降？", "投降", () => ui.giveup?.isConnected && ui.giveup.dispatchEvent(new Event(lib.config.touchscreen ? "touchend" : "click")));
		},
	};
}
