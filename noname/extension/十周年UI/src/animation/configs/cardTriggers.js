/**
 * @fileoverview 装备和延时锦囊的特效。只描述什么时候播放哪个特效，卡牌效果本身由引擎负责。
 */

const failed = (event, player, result) => result?.bool === false;

/** 卡牌名 → { 时机: [特效名, 播放条件] } */
export const cardEffects = {
	taipingyaoshu: { onEquip: ["taipingyaoshu"], onLose: ["taipingyaoshu_lose"] },
	nvzhuang: {
		onEquip: ["nvzhuang", (event, player) => player.sex === "male" && player.countCards("he") > 1],
		onLose: ["nvzhuang", (event, player) => player.sex === "male" && player.countCards("he") > 0],
	},
	zheji: { onEquip: ["zheji"] },
	numa: { onEquip: ["numa"] },
	wuliu: { onEquip: ["wuliu"] },
	duanjian: { onEquip: ["duanjian"] },
	yonglv: { onEquip: ["yonglv"] },
	qixingbaodao: { onEquip: ["qixingbaodao"] },
	lebu: { effect: ["lebu", failed] },
	bingliang: { effect: ["bingliang", failed] },
	shandian: { effect: ["shandian", failed] },
};
