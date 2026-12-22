/**
 * @fileoverview 多套皮肤逐字相同的方法，只在这里写一份
 * 皮肤用 `方法名: shared.方法名` 引用；要改某一套的行为，在那套皮肤里写自己的版本即可。
 */
import { skillButtonTooltip } from "../../../src/ui/skillButtonTooltip.js";

export function createSharedCharacterParts(lib, game, ui, get, ai, _status, app) {
	return {
		/**
		 * 玩家信息弹窗点击处理
		 * @param {Event} e - 事件对象
		 * @param {HTMLElement} node - 节点元素
		 */
		clickPlayerIntro(e, node) {
			e?.preventDefault();
			e?.stopPropagation();
			const plugin = this;
			const player = node || this;

			if (plugin.playerDialog) {
				plugin.playerDialog.delete();
				plugin.playerDialog = null;
			}

			const container = plugin._createDialogContainer();
			plugin.playerDialog = container;
			container.show(player, plugin);
		},

		/**
		 * 获取玩家武将名称
		 * @private
		 * @param {Object} player - 玩家对象
		 * @returns {{name: string, name2: string}} 武将名称
		 */
		_getPlayerNames(player) {
			let name = player.name1 || player.name;
			let name2 = player.name2;

			if (player.classList.contains("unseen") && player !== game.me) {
				name = "unknown";
			}
			if (player.classList.contains("unseen2") && player !== game.me) {
				name2 = "unknown";
			}

			return { name, name2 };
		},

		/**
		 * 创建武将名称
		 * @private
		 * @param {HTMLElement} dialog - 对话框元素
		 * @param {string} name - 主将名称
		 * @param {string} name2 - 副将名称
		 * @param {string} group - 势力
		 */
		_createCharacterName(dialog, name, name2, group) {
			const nametext = this.utils.getCharacterNameText(name, name2);
			const namestyle = ui.create.div(".name", nametext, dialog);
			namestyle.dataset.camp = group;

			if (name && name2) {
				namestyle.style.fontSize = "18px";
				namestyle.style.letterSpacing = "1px";
			}

			const rarity = game.getRarity(name) || "junk";
			const head = ui.create.node("img");
			head.src = this.getRarityIcon(rarity);
			head.style.cssText =
				"display:inline-block;width:61.6px;height:53.2px;top:-13px;position:absolute;background-color:transparent;z-index:1;margin-left:5px;";
			namestyle.appendChild(head);
		},

		/**
		 * 创建技能区域
		 * @private
		 * @param {HTMLElement} container - 容器元素
		 * @param {Object} player - 玩家对象
		 */
		_createSkillSection(container, player) {
			let oSkills = player.getSkills(null, false, false).slice(0);
			if (player === game.me) {
				oSkills = oSkills.concat(player.hiddenSkills);
			}

			if (!oSkills.length) return;

			oSkills.forEach(skillName => {
				const translation = lib.translate[skillName];
				if (!translation || !lib.translate[skillName + "_info"]) return;

				this._createSkillItem(container, skillName, player);
			});
		},

		/**
		 * 创建技能项
		 * @private
		 * @param {HTMLElement} container - 容器元素
		 * @param {string} skillName - 技能名称
		 * @param {Object} player - 玩家对象
		 */
		_createSkillItem(container, skillName, player) {
			const translation = lib.translate[skillName];
			const isAwakened = !player.getSkills().includes(skillName) || player.awakenedSkills.includes(skillName);

			const rawSkillInfo = skillButtonTooltip.getSkillDescription(skillName, player);
			const formattedSkillInfo = skillButtonTooltip.formatSkillDescription(rawSkillInfo);

			const skillNameHtml = isAwakened ? `<span style="opacity:0.5">${translation}： </span>` : `${translation}： `;
			const skillInfoHtml = isAwakened
				? `<span style="opacity:0.5;text-indent:10px">${formattedSkillInfo}</span>`
				: `<span style="text-indent:10px">${formattedSkillInfo}</span>`;

			let skillContent = `<div data-color>${skillNameHtml}</div><div>${skillInfoHtml}`;

			if (lib.skill[skillName].clickable && player === game.me) {
				skillContent += '<br><div class="menubutton skillbutton" style="position:relative;margin-top:5px">点击发动</div>';
			}
			skillContent += "</div>";

			const skillDiv = ui.create.div(".xskill", skillContent, container);

			this._attachSkillButtonHandler(skillDiv, skillName, player);
			this._attachAutoSkillHandler(container, skillName, translation);
		},

		/**
		 * 附加技能按钮处理器
		 * @private
		 * @param {HTMLElement} skillDiv - 技能元素
		 * @param {string} skillName - 技能名称
		 * @param {Object} player - 玩家对象
		 */
		_attachSkillButtonHandler(skillDiv, skillName, player) {
			if (!lib.skill[skillName].clickable || player !== game.me) return;

			const skillButton = skillDiv.querySelector(".skillbutton");
			if (!skillButton) return;

			if (!_status.gameStarted || (lib.skill[skillName].clickableFilter && !lib.skill[skillName].clickableFilter(player))) {
				skillButton.classList.add("disabled");
				skillButton.style.opacity = 0.5;
			} else {
				skillButton.link = player;
				skillButton.func = lib.skill[skillName].clickable;
				skillButton.classList.add("pointerdiv");
				skillButton.listen(() => {
					if (this.playerDialog?.delete) {
						this.playerDialog.delete();
					}
				});
				skillButton.listen(ui.click.skillbutton);
			}
		},

		/**
		 * 附加自动发动技能处理器
		 * @private
		 * @param {HTMLElement} container - 容器元素
		 * @param {string} skillName - 技能名称
		 * @param {string} translation - 技能翻译
		 */
		_attachAutoSkillHandler(container, skillName, translation) {
			if (!lib.skill[skillName].frequent && !lib.skill[skillName].subfrequent) return;

			const underlinenode = ui.create.div(".underlinenode on gray", `【${translation}】自动发动`, container);
			underlinenode.style.position = "relative";
			underlinenode.style.paddingLeft = "0";
			underlinenode.style.paddingBottom = "3px";

			if (lib.skill[skillName].frequent && lib.config.autoskilllist.includes(skillName)) {
				underlinenode.classList.remove("on");
			}
			if (lib.skill[skillName].subfrequent) {
				lib.skill[skillName].subfrequent.forEach(sub => {
					if (lib.config.autoskilllist.includes(`${skillName}_${sub}`)) {
						underlinenode.classList.remove("on");
					}
				});
			}
			underlinenode.link = skillName;
			underlinenode.listen(ui.click.autoskill2);
		},
	};
}
