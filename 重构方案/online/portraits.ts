/**
 * 游戏本体里没有配图的武将，用同一个人的另一张图代替，不再显示黑影。
 * 本体以后补上了图，就把对应的一行删掉。
 * 下面这些人在库里一张图都没有，仍是黑影：崔芷、陆文漪、刘盼兮、邓晚棠、张臶、孙和、韩玄、势吕壹、小空。
 */
export const STAND_INS: Record<string, string> = {
	xin_zhangliang: "re_zhangliang",
	re_simalang: "simalang",
	ol_fanyufeng: "fanyufeng",
	ol_caizhenji: "caizhenji",
	ol_tw_zhangji: "tw_zhangji",
	star_zhugejin: "zhugejin",
	yao_yuanshu: "star_yuanshu",
	x_yao_yuanshu: "star_yuanshu",
	ol_liufeng: "re_liufeng",
	ol_quancong: "re_quancong",
	ol_sunxiu: "re_sunxiu",
	ol_sb_zhaoyun: "sb_zhaoyun",
	ol_sb_zhangfei: "re_zhangfei",
	ol_sb_jushou: "dc_sb_jushou",
	clan_wuyi: "re_wuyi",
	clan_zhugeguo: "yue_zhugeguo",
	clan_zhugezhan: "zhugezhan",
	dc_feiyi: "feiyi",
	dc_sb_chengpu: "re_chengpu",
	dc_sb_zhonghui: "clan_zhonghui",
	dc_sb_yangfeng: "yangfeng",
	v_guanyinping: "guanyinping",
	dc_chenzhi: "mb_chenzhi",
	wu_lukang: "lukang",
	mb_dingshangwan: "dingshangwan",
	mb_gaoxiang: "gaoxiang",
	mb_xiahoumao: "xiahoumao",
	sb_chentai: "chentai",
	pot_xiahouba: "xiahouba",
	pot_caoshuang: "caoshuang",
	pot_zhangren: "dc_zhangren",
	pot_chenjiao: "chenjiao",
	huan_fazheng: "re_fazheng",
	key_umi2: "key_umi",
};

const swap = (src: unknown) => (typeof src === "string" ? src.replace(/^image\/character\/(\w+)\.jpg$/, (all, id) => (Object.hasOwn(STAND_INS, id) ? `image/character/${STAND_INS[id]}.jpg` : all)) : src);
/** 牌桌、选将框等由引擎显示的地方：在它设置图片的那一步替换（补丁 E20），不管武将包有没有启用都有效 */
export const standIn = (src: unknown): unknown => (Array.isArray(src) ? src.map(swap) : swap(src));
