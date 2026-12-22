/**
 * @fileoverview 多套皮肤逐字相同的方法，只在这里写一份
 * 皮肤用 `方法名: shared.方法名` 引用；要改某一套的行为，在那套皮肤里写自己的版本即可。
 */
import { record } from "../../../src/bridge/index.js";

export function createSharedLbtnParts(lib, game, ui, get, ai, _status, app) {
	return {
		content(next) {
			record(lib.skill, "_uicardupdate");
			lib.skill._uicardupdate = {
				trigger: { player: "phaseJieshuBegin" },
				forced: true,
				unique: true,
				popup: false,
				silent: true,
				noLose: true,
				noGain: true,
				noDeprive: true,
				priority: -Infinity,
				filter: (event, player) => player === game.me,
				content() {
					ui.updateSkillControl?.(game.me, true);
				},
			};
		},

		// 初始化全选按钮覆盖
		initSelectAllOverride() {
			record(ui.create, "cardChooseAll");
			ui.create.cardChooseAll = () => null;

			const initObserver = () => {
				if (!ui.control) return;
				const observer = new MutationObserver(mutations => {
					mutations.forEach(mutation => {
						mutation.addedNodes.forEach(node => {
							if (node.nodeType === 1 && node.classList?.contains("control")) {
								const first = node.firstElementChild;
								if (first && /^[全反]选$/.test(first.innerHTML) && node.childElementCount === 1) {
									node.remove();
									ui.updatec?.();
								}
							}
						});
					});
				});
				observer.observe(ui.control, { childList: true });
			};

			if (ui.control) initObserver();
			else lib.arenaReady?.push(initObserver);
		},

		createHandcardNumber() {
			const isRight = lib.config["extension_十周年UI_rightLayout"] === "on";
			ui.create.div(".settingButton", ui.arena);
			ui.create.div(".tuoguanButton", ui.arena, ui.click.auto);

			const className = isRight ? ".handcardNumber" : ".handcardNumber1";
			const node = ui.create.div(className, ui.arena).hide();
			node.node = {
				cardPicture: ui.create.div(".cardPicture", node),
				cardNumber: ui.create.div(".cardNumber", node),
			};

			node.updateCardnumber = function () {
				if (!game.me) return;
				const current = game.me.countCards("h") || 0;
				const limit = game.me.getHandcardLimit() || 0;
				const color = current > limit ? "red" : "white";
				const displayLimit = limit === Infinity ? "∞" : limit;
				this.node.cardNumber.innerHTML = `<span><font color="${color}">${current}</font><sp style="font-size:15px;font-family:yuanli;color:#FFFCF5;">/</sp>${displayLimit}</span>`;
				this.show();
				game.addVideo("updateCardnumber", null, { cardNumber: limit });
			};

			node.node.cardNumber.interval = setInterval(() => ui.handcardNumber?.updateCardnumber(), 1000);
			game.addVideo("createhandcardNumber");
			return node;
		},
	};
}
