/**
 * @fileoverview 覆写归类表：十周年 UI 改动引擎的每一处，都必须能在这里查到类别。
 *
 * - view  只改界面、动画、音效，或只是在原方法前后追加这些
 * - query 改查询函数的显示结果，不影响规则数值
 * - hook  通过引擎提供的扩展点追加，不替换任何东西
 * - rules 会影响结算、联机同步或玩家可用的操作。默认拒绝，只有写明理由的才放行
 */

/** 按路径精确归类；同一组共用类别 */
const GROUPS = [
	["view", "game", "$swapElement $elementGoto swapSeat swapPlayer swapControl addGlobalSkill removeGlobalSkill logv over loop playAudio trySkillAudio tryDieAudio updateRoundNumber updateRoundNum updateCardNum saveConfig Jindutiaoplayer as_removeText as_showText as_removeImage as_showImage showJDTsImage showJDTsText addChatWord updateChatWord showChatWordBackgroundX showChatWord mouseChatDiv open_lifesay open_xuwu open_emoji ui_identityShow_update"],
	["query", "get", "skillState objtype slimNameHorizontal prefixSpan"],
	["view", "ui", "updatec updatehl updatej updatem updatez update updatejm updatexr clear updateSkillControl identityShow_update updateRoundNumber"],
	["view", "ui.create", "cardTempName prebutton rarity button control dialog selectlist identityCard spinningIdentityCard arena pause characterDialog me player card cards cardChooseAll confirm skills skills2 skills3 gskills skillControl gskillControl character"],
	["view", "ui.click", "card intro identity volumn cancel skill target pause"],
	["view", "lib.init", "cssstyles layout startBefore"],
	["view", "lib", "_luckyCard clearAllSkillDisplay refreshPlayerSkills removeFirstByClass createTipImg setIntro _originalPlayerSay"],
	["view", "lib.element.dialog", "open close hide"],
	["view", "lib.element.control", "open add close replace updateLayout"],
	["view", "lib.element.card", "$init copy updateTransform moveTo moveDelete"],
	["view", "lib.element.event", "trigger addMessageHook triggerMessage"],
	[
		"view",
		"lib.element.player",
		"$syncExpand $changeZhuanhuanji setSeatNum reinitCharacter $showCharacter $init changeSkin $reinit $uninit smoothAvatar say $update updateMark line setIdentity damage markSkill unmarkSkill markSkillCharacter $markSkillCharacter markCharacter mark addSkillTrigger addSkill awakenSkill restoreSkill removeSkillTrigger removeSkill $draw $compareMultiple $compare $throw $throwordered2 $give $handleEquipChange $addVirtualJudge $gain2 $skill $damagepop $damage $die $phaseJudge $dieAfter playDynamic stopDynamic _decadeUIApplyDynamicSkin checkAndAddExperienceSuffix checkBoundsCache queueCssAnimation decadeUI_updateShowCards setSkillYinYang $setSkillYinYang setSkillState $setSkillState group inits showCharacterEnd hideCharacter changeCharacter removeCharacter isUnderControl getState setModeState",
	],
	["view", "lib.element.player", "useCard respond lose useCardAnimateBefore respondAnimateBefore directgain directgains"],
	["hook", "lib.hooks", "checkBegin checkCard checkTarget checkButton checkEnd uncheckBegin uncheckCard uncheckTarget uncheckButton uncheckEnd checkOverflow checkSkillAnimate addSkillCheck removeSkillCheck gameStart gameOver"],
	["hook", "lib", "onover"],
	["view", "lib.skill", "global _usecard _discard _decadePrefixMark dcqixin dddfenye mx_start mx_borderLevel decadeUI_usecardBegin decadeUI_dieKillEffect _hpLossAnimation _wjmh_huifushuzi_ _wjmh_xunishuzi_ _wjmh_shanghaishuzi_ _preparePhaseAudio _hpLossAudio _wjBackground _uicardupdate _zhuanhuanjiUpdate _wmkzSayChange ghujia jsrgzhasi_undist olhedao guhuo_guess"],
	["view", "lib.card", "lebu shandian bingliang taipingyaoshu wuliu qixingbaodao duanjian yonglv numa zheji nvzhuang"],
];

/** 允许存在的规则类改动，必须写明理由 */
export const ALLOWED_RULES = {
	"lib.element.content.gain": "结算由引擎步骤完成，这里只替换动画和新牌的摆放位置",
	"lib.element.content.lose": "结算由引擎步骤完成，这里只把弃牌动画挪到离手之后",
	"lib.element.content.judge": "结算由引擎步骤完成，这里只替换亮出判定牌的画面",
	"lib.element.content.gameDraw": "发牌由引擎完成，这里只追加手气卡界面；手气卡开关仍由模式设置决定",
	"lib.skill._slyh": "可选功能“官方势力”，设置里可关",
	"lib.group": "可选功能“官方势力”，设置里可关",
	"lib.skill._decadeUI_recastable_recast": "可选功能“重铸交互（Beta）”，默认关闭",
	"lib.skill._decadeUI_recastable_enable": "可选功能“重铸交互（Beta）”，默认关闭",
	"lib.skill._recasting": "可选功能“重铸交互（Beta）”，默认关闭",
};

const KINDS = new Map(GROUPS.flatMap(([kind, prefix, names]) => names.split(" ").map(name => [`${prefix}.${name}`, kind])));

/**
 * @param {string} path 例如 "lib.element.player.$draw"
 * @returns {"view"|"query"|"hook"|"rules"|null} null 表示还没有归类
 */
export function classify(path) {
	if (path in ALLOWED_RULES) return "rules";
	const kind = KINDS.get(path);
	if (kind) return kind;
	// 进度条和对话彩蛋用一批触发技来得知阶段变化，只播放动画
	if (/^lib\.skill\._jdts_/.test(path)) return "view";
	// 自己加的内部标记
	if (/\.__?decade/.test(path)) return "view";
	return null;
}
