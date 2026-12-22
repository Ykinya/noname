/**
 * @fileoverview 适配层：十周年 UI 改动引擎的唯一入口。
 * 每一处改动都在这里登记归属和类别；没有归类的会报警，没有写明理由的规则类改动会被拒绝。
 * 在控制台输入 decadeUI.bridge.list() 可以查看全部登记。
 */
import { lib, game, ui, get } from "noname";
import { ALLOWED_RULES, classify } from "./manifest.js";

/** 引擎对象 → 路径。对象在扩展加载后才齐全，所以每次现查 */
const roots = () => [
	[lib.element?.player, "lib.element.player"],
	[lib.element?.card, "lib.element.card"],
	[lib.element?.dialog, "lib.element.dialog"],
	[lib.element?.control, "lib.element.control"],
	[lib.element?.event, "lib.element.event"],
	[lib.element?.GameEvent?.prototype, "lib.element.event"],
	[lib.element?.Player?.prototype, "lib.element.player"],
	[lib.element?.content, "lib.element.content"],
	[lib.init, "lib.init"],
	[lib.skill, "lib.skill"],
	[lib.card, "lib.card"],
	[ui.create, "ui.create"],
	[ui.click, "ui.click"],
	[lib, "lib"],
	[game, "game"],
	[ui, "ui"],
	[get, "get"],
];

/** @type {Map<string, {kind: string, times: number, added: boolean}>} */
const entries = new Map();

const pathOf = (target, key) => {
	const root = roots().find(([object]) => object === target);
	return root ? `${root[1]}.${key}` : null;
};

/**
 * 登记一处改动。目标不是引擎对象（例如某个对话框实例）时不需要登记。
 * @returns {boolean} 是否允许改动
 */
export function record(target, key) {
	const path = pathOf(target, key);
	if (!path) return true;
	const kind = classify(path);
	if (kind === "rules" && !ALLOWED_RULES[path]) {
		console.error(`[十周年UI] 拒绝改动 ${path}：规则类改动必须在 bridge/manifest.js 写明理由`);
		return false;
	}
	if (!kind) console.warn(`[十周年UI] ${path} 还没有在 bridge/manifest.js 归类`);
	const entry = entries.get(path);
	if (entry) entry.times++;
	else entries.set(path, { kind: kind ?? "未归类", times: 1, added: !(key in target) });
	return true;
}

/**
 * 替换或新增引擎对象的一个成员
 * @returns {*} 原来的值
 */
export function replace(target, key, value) {
	const original = target[key];
	if (record(target, key)) target[key] = value;
	return original;
}

/** 按树形结构批量替换；函数和数组视为叶子 */
export function replaceTree(target, tree) {
	for (const [key, value] of Object.entries(tree)) {
		if (typeof value === "function" || Array.isArray(value)) replace(target, key, value);
		else replaceTree((target[key] ??= {}), value);
	}
}

/** 合并技能或卡牌的若干成员 */
export function extend(collection, name, members) {
	if (record(collection, name)) collection[name] = Object.assign(collection[name] ?? {}, members);
}

/** 供控制台和测试使用 */
export const bridge = {
	/** 列出全部登记；传入类别则只列该类 */
	list(kind) {
		return [...entries].filter(([, e]) => !kind || e.kind === kind).map(([path, e]) => ({ path, ...e, reason: ALLOWED_RULES[path] }));
	},
	record,
	replace,
};
