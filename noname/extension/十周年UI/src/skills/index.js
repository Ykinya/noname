/**
 * @fileoverview 十周年UI - 技能模块入口
 * @description 统一导出和初始化所有技能模块
 * @module skills
 */

import { lib, game, get, _status } from "noname";
import { initRecast } from "./recast.js";
import { extend, record, replace } from "../bridge/index.js";
import { guhuoWithScene } from "../bridge/settlement.js";

// 导入拆分的技能模块
import { animateSkill } from "./animate.js";
import { baseSkill } from "./base.js";
import { inheritSkill } from "./inherit.js";
import { inheritSubSkill, factionOptimizeSkill } from "./sub-skills.js";

// 导出各模块供外部使用
export { animateSkill, baseSkill, inheritSubSkill };

/**
 * 初始化技能模块
 * @description 注册所有技能到游戏系统
 * @returns {void}
 */
export function initSkills() {
	if (_status.connectMode) return;

	// 挂载到decadeUI
	decadeUI.animateSkill = animateSkill;
	decadeUI.skill = baseSkill;
	decadeUI.inheritSkill = inheritSkill;
	decadeUI.inheritSubSkill = inheritSubSkill;

	// 注册动画技能
	for (const key of Object.keys(animateSkill)) {
		replace(lib.skill, key, animateSkill[key]);
		game.addGlobalSkill(key);
	}

	// 注册基础技能
	for (const key of Object.keys(baseSkill)) replace(lib.skill, key, baseSkill[key]);

	// 合并继承技能
	for (const key of Object.keys(inheritSkill)) {
		if (lib.skill[key]) extend(lib.skill, key, inheritSkill[key]);
	}

	// 蛊惑：流程用引擎版本，只换盖牌和翻牌的画面
	if (lib.skill.guhuo_guess) extend(lib.skill, "guhuo_guess", { content: guhuoWithScene(lib.skill.guhuo_guess.content) });

	// 天书：标记图片在十周年 UI 里贴在 text 节点上
	const { olhedao } = lib.skill;
	if (olhedao?.tianshuClear) {
		const { tianshuClear } = olhedao;
		extend(lib.skill, "olhedao", {
			tianshuClear(skill, player, num = 1) {
				tianshuClear.call(this, skill, player, num);
				const mark = player.marks[skill];
				if (!mark?.text || get.info(skill)?.nopop) return;
				mark.style.removeProperty("background-image");
				mark.text.setBackgroundImage(lib.skill[skill].markimage);
			},
		});
	}

	// 合并继承子技能
	for (const key of Object.keys(inheritSubSkill)) {
		if (!lib.skill[key]?.subSkill) continue;
		for (const j of Object.keys(inheritSubSkill[key])) {
			if (lib.skill[key].subSkill[j]) {
				record(lib.skill, `${key}_${j}`);
				Object.assign(lib.skill[key].subSkill[j], inheritSubSkill[key][j]);
			}
		}
	}

	// 势力优化
	if (lib.config["extension_十周年UI_shiliyouhua"]) {
		record(lib, "group");
		Object.defineProperty(lib, "group", {
			get: () => ["wei", "shu", "wu", "qun", "jin"],
			set: () => {},
		});
		replace(lib.skill, "_slyh", factionOptimizeSkill._slyh);
	}

	// 初始化重铸模块
	initRecast();
}
