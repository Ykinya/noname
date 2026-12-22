/**
 * @fileoverview 继承技能模块
 * @description 用于扩展已有技能的覆写定义
 * @module skills/inherit
 */

import { lib, game, ui, get, _status } from "noname";

/**
 * @type {Object.<string, Object>}
 * @description 继承技能集合，用于扩展已有技能
 */
export const inheritSkill = {
	/**
	 * 分野比较动画
	 * @description 自定义分野技能的比较动画
	 */
	dddfenye: {
		$compareFenye(players, cards1, targets, cards2) {
			game.broadcast(
				(players, cards1, targets, cards2) => {
					lib.skill.dddfenye.$compareFenye(players, cards1, targets, cards2);
				},
				players,
				cards1,
				targets,
				cards2
			);

			game.addVideo("compareFenye", [get.targetsInfo(players), get.cardsInfo(cards1), get.targetsInfo(targets), get.cardsInfo(cards2)]);

			for (let i = players.length - 1; i >= 0; i--) {
				players[i].$throwordered2(cards1[i].copy(false));
			}
			for (let i = targets.length - 1; i >= 0; i--) {
				targets[i].$throwordered2(cards2[i].copy(false));
			}
		},
	},

	/**
	 * 齐心技能 - 角色切换
	 * @description 刘协曹节的角色切换动画
	 */
	dcqixin: {
		mark: undefined,
		init(player, skill) {
			if (_status.gameStarted && !player.storage.dcqixin_hp) {
				player.storage.dcqixin_hp = [player.maxHp, player.maxHp];
			}
			if (!player.marks[skill]) player.markSkill(skill);
			game.broadcastAll(
				(player, skill) => {
					lib.skill.dcqixin.$zhuanhuanji(skill, player);
				},
				player,
				skill
			);
		},
		$zhuanhuanji(skill, player) {
			const character = player.storage[skill] ? "caojie" : "liuxie";
			const mark = player.marks[skill];

			if (mark) {
				mark.setBackground(character, "character");
				mark._name = character;
				mark.style.setProperty("background-size", "cover", "important");
				mark.text.style.setProperty("font-size", "0px", "important");
			}

			player.changeSkin({ characterName: "liuxiecaojie" }, `liuxiecaojie${player.storage[skill] ? "_shadow" : ""}`);
		},
	},
};
