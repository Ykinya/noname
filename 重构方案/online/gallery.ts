/**
 * 图鉴：全部武将和卡牌，大图下面直接列出技能或效果，太长的收起，鼠标放上去看全文，点开看大图。
 * 也用来选头像。模式选择页还没载入武将包，这时从刚下载的原始数据里取。
 */
import { STAND_INS } from "./portraits.ts";
interface Engine {
	lib: any;
	game: any;
	ui: any;
	get: any;
	_status: any;
}
export interface Item {
	id: string;
	name: string;
	/** 所在的武将包或卡牌包 */
	pack: string;
	image: string;
	note: string;
	texts: { name: string; text: string; kind: string }[];
}

let engine: Engine;
export const useEngine = (value: Engine): void => void (engine = value);

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) => {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
};
const GROUPS: Record<string, string> = { wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋", shen: "神", western: "西", key: "键" };

/** 去掉标签和多余空白，只留文字 */
const plain = (html: unknown): string =>
	String(html ?? "")
		.replace(/<br\s*\/?>/gi, " ")
		.replace(/<[^>]*>/g, "")
		.replace(/&nbsp;/g, " ")
		.replace(/\s+/g, " ")
		.trim();

/** 还没进模式时，技能和译名分散在各个武将包里（一个武将的技能可能写在别的包），合起来用 */
let merged: { translate: Record<string, string>; skill: Record<string, any> } | undefined;
function raw() {
	if (merged) return merged;
	const { lib } = engine, value = { translate: { ...lib.translate }, skill: {} };
	for (const pack of Object.values<any>(lib.imported?.character ?? {})) {
		Object.assign(value.translate, pack.translate);
		Object.assign(value.skill, pack.skill);
	}
	return (merged = value);
}
const rawSkills = (): Record<string, any> => (engine.lib.imported ? raw().skill : {});

/** 主动、锁定、限定……只用于在图鉴里标注 */
function kindOf(skill: string): string {
	const info = engine.lib.skill?.[skill] ?? rawSkills()[skill];
	if (!info) return "";
	if (info.limited) return "限定技";
	if (info.juexingji) return "觉醒技";
	if (info.zhuanhuanji) return "转换技";
	if (info.enable) return "主动技";
	if (info.locked === true || (info.locked !== false && (info.mod || info.forced) && !info.enable)) return "锁定技";
	return "被动技";
}

function characters(): Item[] {
	const { lib, get } = engine, result: Item[] = [], seen = new Set<string>();
	const push = (id: string, info: any, pack: string, words: Record<string, string>, skillText: (s: string) => string) => {
		if (seen.has(id) || !words[id] || !info || info.isUnseen) return;
		seen.add(id);
		const [, group, hp, skills = []] = Array.isArray(info) ? info : [info.sex, info.group, info.maxHp ?? info.hp, info.skills];
		result.push({
			id,
			name: plain(words[id]),
			pack,
			image: portrait(id, info),
			note: `${GROUPS[group] ?? plain(words[group] ?? group)}　${String(hp).split("/")[0]} 体力`,
			texts: (skills as string[]).filter(s => words[s] && words[s + "_info"]).map(s => ({ name: plain(words[s]), text: plain(skillText(s)), kind: kindOf(s) })),
		});
	};
	if (Object.keys(lib.character ?? {}).length) {
		for (const [pack, list] of Object.entries<any>(lib.characterPack)) {
			if (/^mode_(banned|favourite)$/.test(pack)) continue;
			const title = plain(lib.translate[pack + "_character_config"] ?? pack.replace(/^mode_(extension_)?/, ""));
			for (const id of Object.keys(list)) push(id, lib.character[id] ?? list[id], title, lib.translate, s => get.skillInfoTranslation?.(s, null, false) ?? lib.translate[s + "_info"]);
		}
	} else
		for (const [key, pack] of Object.entries<any>(lib.imported?.character ?? {})) {
			const words = raw().translate;
			for (const [id, info] of Object.entries(pack.character ?? {})) push(id, info, plain(words[key + "_character_config"] ?? key), words, s => words[s + "_info"]);
		}
	return result;
}

/** 与引擎的 setBackground 规则一致：先看有没有指定图片，再按名字取 */
function portrait(id: string, info: any): string {
	if (STAND_INS[id]) return `${engine.lib.assetURL}image/character/${STAND_INS[id]}.jpg`;
	const { lib } = engine, marks: string[] = Array.isArray(info) ? (info[4] ?? []) : [...(info.img ? ["img:" + info.img] : []), ...(info.trashBin ?? [])];
	for (const mark of marks) {
		if (typeof mark !== "string") continue;
		if (mark.startsWith("img:")) return resolve(mark.slice(4));
		if (mark.startsWith("ext:")) return `${lib.assetURL}extension/${mark.slice(4)}`;
		if (mark.startsWith("character:")) return `${lib.assetURL}image/character/${mark.slice(10)}.jpg`;
	}
	return `${lib.assetURL}image/character/${id}.jpg`;
}
const resolve = (path: string) => (/^(https?:|data:|blob:|\/)/.test(path) ? path : engine.lib.assetURL + path);

function cards(): Item[] {
	const { lib } = engine, result: Item[] = [], seen = new Set<string>();
	const TYPES: Record<string, string> = { basic: "基本牌", trick: "锦囊牌", delay: "延时锦囊", equip: "装备牌" };
	for (const [pack, list] of Object.entries<any>(lib.cardPack ?? {})) {
		if (/^mode_/.test(pack)) continue;
		for (const id of list as string[]) {
			const info = lib.card[id];
			if (seen.has(id) || !info || !lib.translate[id] || !lib.translate[id + "_info"] || info.derivation) continue;
			seen.add(id);
			const image = info.image ? (String(info.image).startsWith("ext:") ? `${lib.assetURL}extension/${info.image.slice(4)}` : resolve(info.image)) : `${lib.assetURL}image/card/${id}.${info.fullimage ? "jpg" : "png"}`;
			result.push({ id, name: plain(lib.translate[id]), pack: plain(lib.translate[pack + "_card_config"] ?? pack), image, note: TYPES[info.type] ?? "其他", texts: [{ name: "", text: plain(lib.translate[id + "_info"]), kind: "" }] });
		}
	}
	return result;
}

/** 某个武将或卡牌的说明，给设置里的“武将”“卡牌”页用 */
export function describe(kind: "character" | "card", id: string): Item | undefined {
	index[kind] ??= new Map((kind === "character" ? characters() : cards()).map(item => [item.id, item]));
	return index[kind]!.get(id);
}
const index: { character?: Map<string, Item>; card?: Map<string, Item> } = {};

// ── 悬停时的全文 ──
let tip: HTMLElement | null = null;
const fullText = (item: Item) => item.texts.map(({ name, text, kind }) => element("p", {}, ...(name ? [element("b", { textContent: name }), ...(kind ? [element("i", { textContent: kind })] : [])] : []), text));
export function hint(node: HTMLElement, item: () => Item | undefined): void {
	if (!matchMedia("(hover: hover)").matches) return;
	node.addEventListener("pointerenter", () => {
		const value = item();
		if (!value?.texts.length) return;
		tip?.remove();
		tip = element("div", { className: "ng-tip" }, element("h3", { textContent: value.name }), ...fullText(value));
		document.body.append(tip);
		const box = node.getBoundingClientRect(), { offsetWidth: w, offsetHeight: h } = tip;
		tip.style.left = Math.max(8, box.right + w + 12 < innerWidth ? box.right + 8 : box.left - w - 8) + "px";
		tip.style.top = Math.max(8, Math.min(box.top, innerHeight - h - 8)) + "px";
	});
	node.addEventListener("pointerleave", () => (tip?.remove(), (tip = null)));
}

/** 大图下面的技能摘要 */
export function summary(item: Item): HTMLElement {
	return element("div", { className: "ng-summary" }, ...(item.texts.length ? item.texts.map(({ name, text, kind }) => element("p", {}, ...(name ? [element("b", { textContent: name, className: kind === "主动技" || kind === "限定技" ? "active" : "" })] : []), text)) : [element("p", { textContent: "没有技能" })]));
}

const lazy = new IntersectionObserver(
	entries => {
		for (const { isIntersecting, target } of entries) {
			if (!isIntersecting) continue;
			lazy.unobserve(target);
			const image = target as HTMLImageElement;
			image.src = image.dataset.src!;
		}
	},
	{ rootMargin: "300px" }
);
const picture = (item: Item) => {
	const image = element("img", { alt: item.name, decoding: "async", draggable: false });
	image.dataset.src = item.image;
	image.onerror = () => {
		image.onerror = null;
		image.src = `${engine.lib.assetURL}image/character/default_silhouette_male.jpg`;
	};
	lazy.observe(image);
	return image;
};

export interface GalleryOptions {
	kind: "character" | "card";
	title: string;
	/** 给了就是“挑一个”：点了立即选中并关闭 */
	pick?: (item: Item) => void;
	selected?: string;
}

export function openGallery({ kind, title, pick, selected }: GalleryOptions): void {
	document.getElementById("noname-gallery")?.remove();
	const items = kind === "character" ? characters() : cards(), packs = [...new Set(items.map(item => item.pack))];
	const search = element("input", { type: "search", className: "ng-settings-search", placeholder: kind === "character" ? "搜武将名或技能" : "搜卡牌名或效果", autocomplete: "off", spellcheck: false });
	const close = () => (tip?.remove(), root.remove());
	const closeButton = element("button", { type: "button", className: "ng-btn small", textContent: "关闭", onclick: close });
	const nav = element("nav", { className: "ng-packs" }), grid = element("div", { className: "ng-grid" }), count = element("p", { className: "ng-count" });
	const root = element("section", { id: "noname-gallery", className: "ng-page" }, element("header", {}, element("h1", { className: "ng-title", textContent: title }), count, search, closeButton), nav, grid);
	root.setAttribute("role", "dialog");
	root.setAttribute("aria-label", title);
	// 挡住下面的牌桌，别让点击漏过去
	for (const type of ["click", "touchend", "touchstart", "pointerdown", "mousedown", "wheel"]) root.addEventListener(type, event => event.stopPropagation(), { passive: true });

	const card = (item: Item) => {
		const node = element("button", { type: "button", className: "ng-card" + (item.id === selected ? " selected" : "") }, picture(item), element("span", { className: "ng-card-name", textContent: item.name }), element("small", { textContent: item.note }));
		if (kind === "card") node.classList.add("is-card");
		if (!pick) node.append(summary(item));
		node.onclick = () => (pick ? (pick(item), close()) : detail(item));
		hint(node, () => item);
		return node;
	};
	// 两千多个武将，滚到哪里画到哪里
	let shown: Item[] = [], drawn = 0;
	const more = () => {
		const next = shown.slice(drawn, drawn + 60);
		drawn += next.length;
		grid.append(...next.map(card));
	};
	grid.addEventListener("scroll", () => grid.scrollTop + grid.clientHeight > grid.scrollHeight - 900 && more(), { passive: true });
	let pack = "";
	const refresh = () => {
		const words = search.value.trim().toLowerCase();
		shown = items.filter(item => (!pack || item.pack === pack) && (!words || item.name.toLowerCase().includes(words) || item.id.toLowerCase().includes(words) || item.texts.some(t => t.name.includes(words) || (words.length > 1 && t.text.includes(words)))));
		// 名字对得上的排前面
		if (words) shown.sort((a, b) => Number(b.name.includes(words)) - Number(a.name.includes(words)));
		drawn = 0;
		grid.replaceChildren();
		grid.scrollTop = 0;
		count.textContent = `${shown.length} ${kind === "character" ? "名" : "张"}`;
		if (!shown.length) grid.append(element("p", { className: "ng-none", textContent: "没有找到" }));
		more();
		for (const button of nav.children) button.setAttribute("aria-pressed", String((button as HTMLElement).dataset.pack === pack));
	};
	for (const name of ["", ...packs]) {
		const button = element("button", { type: "button", textContent: name || "全部", onclick: () => ((pack = name), refresh()) });
		button.dataset.pack = name;
		nav.append(button);
	}
	let timer = 0;
	search.addEventListener("input", () => (clearTimeout(timer), (timer = window.setTimeout(refresh, 150))));
	root.addEventListener("keydown", event => {
		event.stopPropagation();
		if (event.key === "Escape") close();
	});

	const detail = (item: Item) => {
		const box = element("dialog", { className: "ng-detail ng-panel" });
		const image = element("img", { src: item.image, alt: item.name });
		image.onerror = () => ((image.onerror = null), (image.src = `${engine.lib.assetURL}image/character/default_silhouette_male.jpg`));
		const actions = element("div", { className: "ng-actions" });
		if (kind === "character")
			actions.append(
				element("button", {
					type: "button",
					className: "ng-btn small",
					textContent: "设为头像",
					onclick: event => {
						saveAvatar(item.id);
						(event.target as HTMLButtonElement).textContent = "已设为头像";
					},
				})
			);
		actions.append(element("button", { type: "button", className: "ng-btn small primary", textContent: "关闭", onclick: () => box.close() }));
		box.append(image, element("div", { className: "ng-detail-text" }, element("h2", { className: "ng-title", textContent: item.name }), element("p", { className: "ng-detail-note", textContent: `${item.pack}　${item.note}` }), ...fullText(item)), actions);
		box.onclose = () => box.remove();
		box.onclick = event => event.target === box && box.close();
		root.append(box);
		box.showModal();
	};
	document.body.append(root);
	refresh();
	if (matchMedia("(hover: hover)").matches) search.focus({ preventScroll: true });
}

// ── 头像 ──
export const avatarOf = (id: string): string => (engine.lib.character?.[id] ? portrait(id, engine.lib.character[id]) : describe("character", id)?.image) ?? `${engine.lib.assetURL}image/character/caocao.jpg`;
export function saveAvatar(id: string): void {
	const { game, get } = engine;
	game.saveConfig("connect_avatar", id);
	game.saveConfig("connect_avatar", id, "connect");
	// 在大厅里立即让别人看到
	if (game.onlinehall) game.send("server", "changeAvatar", get.connectNickname(), id);
	document.dispatchEvent(new CustomEvent("noname-profile"));
}
export const chooseAvatar = (): void => openGallery({ kind: "character", title: "选择头像", selected: engine.lib.config.connect_avatar ?? "caocao", pick: item => saveAvatar(item.id) });
