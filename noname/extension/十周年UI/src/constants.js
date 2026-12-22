/**
 * @fileoverview 全局常量定义
 * @description 消除魔法数字，集中管理常量
 * @module constants
 */

/**
 * 卡牌动画相关时间（毫秒）
 */
export const CARD_ANIMATION = {
	/** 卡牌移动删除延迟 */
	MOVE_DELETE_DELAY: 460,
	/** 卡牌过渡动画时长 */
	TRANSITION_DURATION: 400,
	/** 幻影效果清理延迟 */
	GHOST_CLEANUP_DELAY: 100,
};

/**
 * UI动画相关时间（毫秒）
 */
export const UI_ANIMATION = {
	/** 游戏重载延迟 */
	RELOAD_DELAY: 100,
	/** 布局初始化延迟 */
	LAYOUT_INIT_DELAY: 500,
	/** UI更新延迟 */
	UI_UPDATE_DELAY: 1000,
	/** 阶段提示动画时长 */
	PHASE_ANIMATION_DURATION: 1000,
};

/**
 * 布局相关常量
 */
export const LAYOUT = {
	/** 卡牌选中偏移量（桌面端） */
	CARD_SELECT_OFFSET_DESKTOP: 12,
	/** 卡牌选中偏移量（移动端） */
	CARD_SELECT_OFFSET_MOBILE: 10,
	/** 显示卡牌面板偏移 */
	SHOW_CARDS_OFFSET: 10,
	/** 显示卡牌面板顶部位置 */
	SHOW_CARDS_TOP: 90,
};

