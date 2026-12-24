/**
 * @fileoverview 技能控制插件入口
 */
import { lib, game, ui, get, ai, _status } from "noname";
import { getCurrentSkin, createSkillPluginForSkin } from "./skins/index.js";
import { getAvailableSkills } from "./skins/gskillMixin.js";
import { showUsableSkills } from "../../src/ui/usableSkills.js";

/**
 * 创建技能插件
 * @returns {Promise<Object|null>}
 */
export async function createSkillPlugin(lib, game, ui, get, ai, _status, app) {
	const plugin = await createSkillPluginForSkin(getCurrentSkin(), lib, game, ui, get, ai, _status, app);
	const control = plugin?.controlElement;
	if (control) {
		const { update } = control;
		control.update = function () {
			if (game.me) showUsableSkills(this, getAvailableSkills(ui), plugin.clickSkill);
			return update.call(this);
		};
	}
	return plugin;
}
