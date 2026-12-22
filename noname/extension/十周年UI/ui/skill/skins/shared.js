/**
 * @fileoverview 多套皮肤逐字相同的方法，只在这里写一份
 * 皮肤用 `方法名: shared.方法名` 引用；要改某一套的行为，在那套皮肤里写自己的版本即可。
 */
import { isGSkillCacheSame } from "./gskillMixin.js";

export function createSharedSkillParts(lib, game, ui, get, ai, _status, app) {
	return {
		// 获取虚拟装备的技能
		_getExtraEquipSkills(player) {
			const skills = [];
			if (!player?.extraEquip?.length) return skills;
			for (const [sourceSkill, equipName] of player.extraEquip) {
				const info = lib.skill[sourceSkill];
				if (info?.group) {
					const groups = Array.isArray(info.group) ? info.group : [info.group];
					groups.forEach(g => {
						if (lib.skill[g]?.equipSkill) skills.push(g);
					});
				}
				if (equipName && lib.card[equipName]?.skills) {
					skills.push(...lib.card[equipName].skills);
				}
			}
			return skills;
		},

		// 设置gskill缓存
		controlElementSetGSkills(skills, eSkills) {
			if (!skills?.length) return this;
			if (isGSkillCacheSame(this._cachedGSkills, skills)) return this;
			this._cachedGSkills = skills.slice();
			return this;
		},

		initDialogRewrites() {
			app.reWriteFunction(ui.create, {
				dialog: [
					null,
					function (dialog) {
						dialog.classList.add("xdialog");
						app.reWriteFunction(dialog, {
							hide: [
								null,
								function () {
									app.emit("dialog:change", dialog);
								},
							],
						});
					},
				],
			});

			app.reWriteFunction(lib.element.dialog, {
				open: [
					null,
					function () {
						app.emit("dialog:change", this);
					},
				],
				close: [
					null,
					function () {
						app.emit("dialog:change", this);
					},
				],
			});
		},

		initPlayerRewrites() {
			app.reWriteFunction(lib.element.player, {
				markSkill: [
					function (args, name) {
						const info = lib.skill[name];
						if (!info) return;
						if (info.limited || info.intro?.content === "limited") return this;
					},
				],
			});
		},

		initConfigRewrites() {
			app.reWriteFunction(lib.configMenu.appearence.config, {
				update: [
					null,
					function (res, config, map) {
						map.button_press.hide();
					},
				],
			});
		},

		recontent() {
			this.initDialogRewrites();
			this.initPlayerRewrites();
			this.initConfigRewrites();
			this.initEventListeners();
		},

		processSkillMarks(player) {
			const xiandingji = {};
			const juexingji = {};

			player.getSkills("invisible", null, false).forEach(skill => {
				const info = get.info(skill);
				if (!info) return;

				if (get.is.zhuanhuanji(skill, player) || info.limited || info.intro?.content === "limited") {
					xiandingji[skill] = player.awakenedSkills.includes(skill);
				}
				if ((info.juexingji || info.dutySkill) && player.awakenedSkills.includes(skill)) {
					juexingji[skill] = true;
				}
			});

			return { xiandingji, juexingji };
		},

		updateSkillMarks(player, xiandingji, juexingji) {
			let node = player.node.xSkillMarks;
			if (!node) {
				node = player.node.xSkillMarks = ui.create.div(".skillMarks", player);
			}
			node.style.display = "";

			this.cleanupSkillMarks(node, xiandingji, juexingji);
			this.createSkillMarks(node, xiandingji, juexingji, player);
		},

		cleanupSkillMarks(node, xiandingji, juexingji) {
			Array.from(node.childNodes).forEach(item => {
				if (!xiandingji.hasOwnProperty(item.dataset.id) && !juexingji[item.dataset.id]) {
					item.remove();
				}
			});

			Array.from(node.querySelectorAll(".juexingji")).forEach(item => {
				if (!juexingji[item.dataset.id]) item.remove();
			});
		},

		createSkillMarks(node, xiandingji, juexingji, player) {
			Object.entries(xiandingji).forEach(([skill, used]) => {
				if (player.hiddenSkills.includes(skill) && player !== game.me) return;

				const info = lib.skill[skill];
				let item = node.querySelector(`[data-id="${skill}"]`);

				if (!item) {
					const cls = info.zhuanhuanji ? ".skillMarkItem.zhuanhuanji" : ".skillMarkItem.xiandingji";
					item = ui.create.div(cls, node, "");
				}

				item.classList.toggle("used", used);
				item.dataset.id = skill;
			});

			Object.keys(juexingji).forEach(skill => {
				if (player.hiddenSkills.includes(skill) && player !== game.me) return;
				if (node.querySelector(`[data-id="${skill}"]`)) return;

				const info = lib.skill[skill];
				const cls = info.dutySkill ? ".skillMarkItem.duty" : ".skillMarkItem.juexingji";
				const item = ui.create.div(cls, node, "");
				item.dataset.id = skill;
			});
		},

		// 更新xinfu_falu标记
		updateXinfuFaluMarks(player) {
			if (!player.hasSkill("xinfu_falu")) return;
			const node = player.node.xSkillMarks;
			if (!node) return;

			const suitMap = { spade: "spade", heart: "heart", club: "club", diamond: "diamond" };
			const faluMarks = {};

			lib.suit.forEach(suit => {
				const markName = `xinfu_falu_${suit}`;
				if (player.hasMark(markName)) faluMarks[markName] = true;
			});

			node.querySelectorAll('[data-id^="xinfu_falu_"]').forEach(mark => mark.remove());

			Object.keys(faluMarks).forEach(markName => {
				const suit = markName.slice("xinfu_falu_".length);
				if (suitMap[suit]) {
					const item = ui.create.div(".skillMarkItem", node, "");
					item.dataset.id = markName;
					item.classList.add(`xinfu-falu-${suit}`);
				}
			});
		},

		// 更新starcanxi标记
		updateStarcanxiMarks(player) {
			if (!player.hasSkill("starcanxi")) return;
			const node = player.node.xSkillMarks;
			if (!node) return;

			const factions = ["qun", "shu", "wei", "wu", "jin", "shen"];
			const canxiSkills = {};

			factions.forEach(faction => {
				const skillName = `starcanxi_${faction}`;
				if (player.hasSkill(skillName)) canxiSkills[skillName] = true;
			});

			factions.forEach(faction => {
				const mark = node.querySelector(`[data-id="starcanxi_${faction}"]`);
				if (mark) mark.remove();
			});

			Object.keys(canxiSkills).forEach(skillName => {
				const faction = skillName.slice("starcanxi_".length);
				const item = ui.create.div(".skillMarkItem", node, "");
				item.dataset.id = skillName;
				item.classList.add(`starcanxi-${faction}`);
			});
		},
	};
}
