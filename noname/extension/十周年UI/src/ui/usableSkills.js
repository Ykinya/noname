/**
 * @fileoverview 技能栏补全：眼下能主动发动、但各套皮肤没有放进技能栏的（装备、重铸、别人给的公共技能），
 * 也在自己武将旁边放一个按钮。技能写技能名，装备写简称；点了和点装备、点原来的按钮一样。
 */
import { lib, game, ui, get, _status } from "noname";
import { skillButtonTooltip } from "./skillButtonTooltip.js";

/** 按钮只放得下两个字。没列出的取最后两个字，例如“丈八蛇矛”→“蛇矛” */
const SHORT = { muniu: "木马", _recasting: "重铸" };

const cardSkills = name => game.expandSkills((lib.card[name]?.skills ?? []).slice());
const plain = text =>
	String(text ?? "")
		.replace(/<[^>]*>/g, "")
		.trim();

/** 这个技能是哪张装备给的 */
function sourceCard(skill, player) {
	const names = player.getCards("e").map(card => card.name);
	for (const [, name] of player.extraEquip ?? []) if (name) names.push(name);
	return names.find(name => cardSkills(name).includes(skill));
}

/**
 * @param {string} skill
 * @returns {string} 按钮上的字
 */
export function shortName(skill, player = game.me) {
	const card = sourceCard(skill, player);
	if (SHORT[card] ?? SHORT[skill]) return SHORT[card] ?? SHORT[skill];
	if (!card) return plain(get.translation(skill)).slice(0, 2);
	return (plain(lib.translate[`${card}_ab`]) || plain(get.translation(card))).slice(-2);
}

/**
 * 每次刷新技能栏前调用
 * @param {HTMLElement} control 技能栏
 * @param {string[]} usable 眼下能发动的技能
 * @param {Function} click 皮肤自己的点击处理
 */
export function showUsableSkills(control, usable, click) {
	const row = control.node.enable ?? control.node.combined;
	const selected = _status.event?.skill;
	const old = new Map([...row.querySelectorAll(":scope > [data-extra]")].map(node => [node.dataset.id, node]));
	const wanted = usable.filter(skill => lib.skill[skill]?.enable);
	// 点了以后还要能看出选中的是哪个
	if (selected && old.has(selected) && !wanted.includes(selected)) wanted.push(selected);
	const shown = skill => {
		const same = `[data-id="${skill}"]:not([data-extra])`;
		return control.querySelector(same) || ui.gskillControl?.querySelector(same);
	};
	for (const skill of new Set(wanted)) {
		if (shown(skill)) continue;
		if (old.delete(skill)) continue;
		// combined：主动、被动放在一起的皮肤，靠 enable-skill 区分
		const node = ui.create.div(control.node.enable ? ".skillitem" : ".skillitem.enable-skill", row, shortName(skill));
		node.dataset.id = skill;
		node.dataset.extra = "true";
		window.app.listen(node, click);
		skillButtonTooltip.attach(node, skill, game.me);
	}
	for (const node of old.values()) node.remove();
}
