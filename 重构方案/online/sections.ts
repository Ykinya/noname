/**
 * 设置页的两处排版：
 *   · “开始”“选项”“扩展”：各分类接成一页上下滚动，每类有自己的标题，左边的分类用来跳转；
 *   · “武将”“卡牌”：引擎的小图放大，下面直接写出技能或效果。
 * 设置项、图片和它们的点击逻辑仍是引擎的，这里只挪位置。
 */
import { describe, hint, summary } from "./gallery.ts";

/** 只滚动右边这一栏。浏览器自带的 scrollIntoView 会把外层也一起滚，标题栏就跑出屏幕了 */
export function scrollTo(node: Element, block: "start" | "center" = "start"): void {
	const pane = node.closest<HTMLElement>(".right.pane");
	if (!pane) return;
	const outer = pane.getBoundingClientRect(), inner = node.getBoundingClientRect(), scale = outer.height / pane.offsetHeight || 1;
	pane.scrollTop += (inner.top - outer.top - (block === "center" ? (outer.height - inner.height) / 2 : 0)) / scale;
}

interface Nav extends HTMLElement {
	link?: HTMLElement & { morenodes?: any };
	mode?: string;
	_initLink?: () => void;
}
const listen = (node: HTMLElement, act: (event: Event) => void) => {
	// 抢在引擎自己的“换页”之前处理
	for (const type of ["click", "touchend"])
		node.addEventListener(
			type,
			event => {
				event.stopImmediatePropagation();
				if (type === "touchend") event.preventDefault();
				act(event);
			},
			true
		);
};

export interface SectionOptions {
	/** 在标题右边放一个按钮，例如“开始” */
	action?: { label: (nav: Nav) => string; run: (nav: Nav) => void };
	/** 不参加合并的分类（内容不是一条条设置），仍然单独成页 */
	apart?: (nav: Nav) => boolean;
}

/** 返回跳到某一类的函数 */
export function joinSections(page: HTMLElement, { action, apart = () => false }: SectionOptions = {}): (nav: HTMLElement) => void {
	const left = page.querySelector<HTMLElement>(".left.pane")!, right = page.querySelector<HTMLElement>(".right.pane")!;
	const navs = [...left.querySelectorAll<Nav>(":scope > .menubutton")], joined = navs.filter(nav => !apart(nav));
	if (joined.length < 2) return () => {};
	const sections = new Map<Nav, HTMLElement>(), wrap = document.createElement("section");
	wrap.className = "ng-sections";
	let jumping = 0;
	const activate = (nav: Nav) => {
		for (const other of navs) other.classList.toggle("active", other === nav);
	};
	const go = (nav: Nav) => {
		for (const other of navs) if (apart(other)) other.link?.remove();
		wrap.hidden = false;
		activate(nav);
		jumping = Date.now();
		const section = sections.get(nav);
		if (section) scrollTo(section);
	};
	for (const nav of joined) {
		if (!nav.link) nav._initLink?.();
		const section = document.createElement("section"), head = document.createElement("header"), title = document.createElement("h2");
		section.className = "ng-section";
		title.className = "ng-title";
		title.textContent = nav.textContent;
		head.append(title);
		if (action) {
			const button = document.createElement("button");
			button.type = "button";
			button.className = "ng-btn small primary";
			button.textContent = action.label(nav);
			button.onclick = () => (activate(nav), action.run(nav));
			head.append(button);
		}
		section.append(head);
		if (nav.link) section.append(nav.link);
		wrap.append(section);
		sections.set(nav, section);
		listen(nav, () => go(nav));
	}
	right.prepend(wrap);
	for (const nav of navs.filter(apart)) nav.addEventListener("click", () => (wrap.hidden = true));

	// 滚到哪一类，左边就亮哪一类
	right.addEventListener(
		"scroll",
		() => {
			if (wrap.hidden || Date.now() - jumping < 400) return;
			const top = right.getBoundingClientRect().top + 60;
			let current = joined[0];
			for (const nav of joined) if (sections.get(nav)!.getBoundingClientRect().top <= top) current = nav;
			if (!current.classList.contains("active")) activate(current);
		},
		{ passive: true }
	);
	// 引擎有时直接换页（例如从别处点进某个扩展的设置），会把那一页单独挪到最后：放回原位再滚过去
	new MutationObserver(() => {
		for (const nav of joined) if (nav.link?.parentNode === right) (sections.get(nav)!.append(nav.link), go(nav));
	}).observe(right, { childList: true });
	return nav => go(nav as Nav);
}

/** “武将”“卡牌”页 */
export function enlargePictures(page: HTMLElement, kind: "character" | "card", touch: boolean): void {
	const right = page.querySelector<HTMLElement>(".right.pane")!;
	const dress = () => {
		for (const button of right.querySelectorAll<any>(`:scope > div > .button.${kind}`)) {
			const id = Array.isArray(button.link) ? button.link[2] : button.link, entry = document.createElement("div") as HTMLElement & { updateBanned?: () => void };
			entry.className = "ng-entry";
			button.parentNode.classList.add("ng-rich");
			button.replaceWith(entry);
			entry.append(button);
			entry.updateBanned = () => button.updateBanned?.();
			const item = typeof id === "string" ? describe(kind, id) : undefined;
			if (!item) continue;
			const text = summary(item);
			// 点说明和点图片一样；触屏时引擎只认 touchend
			text.addEventListener("click", () => button.dispatchEvent(touch ? new Event("touchend") : new MouseEvent("click")));
			entry.append(text);
			hint(entry, () => item);
		}
	};
	dress();
	new MutationObserver(dress).observe(right, { childList: true, subtree: true });
}
