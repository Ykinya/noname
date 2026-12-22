"use strict";

/**
 * @fileoverview 特效模块入口，导出所有特效相关功能
 */

import "./config.js";
export * from "./utils.js";
import "./line.js";
import "./kill.js";
import "./skill.js";
// ==================== 游戏集成 ====================

import { drawLine } from "./line.js";
import { playKillEffect } from "./kill.js";
import { playSkillEffect } from "./skill.js";
import { setupCardGhost, addGhostTrail, setGhostEffectEnabled } from "./cardGhost.js";

/**
 * 初始化特效模块到 decadeUI
 * @returns {void}
 */
export function setupEffects() {
	if (typeof decadeUI === "undefined") {
		console.error("decadeUI 未定义，无法初始化特效模块");
		return;
	}

	decadeUI.effect = {
		dialog: {
			create: () => decadeUI.dialog.create("effect-dialog dui-dialog"),
		},
		line: drawLine,
		kill: playKillEffect,
		skill: playSkillEffect,
		ghost: {
			add: addGhostTrail,
			setEnabled: setGhostEffectEnabled,
		},
	};

	setupCardGhost();
}
