// 极简 CSS 解析：够用于本项目的样式表（普通规则、@media、@keyframes、@import、@font-face，不含嵌套规则）。
/** @typedef {{type: "rule", selector: string, decls: {prop: string, value: string}[], comment: string} | {type: "raw", text: string, comment: string}} Node */

export function parse(css) {
	const nodes = [];
	let i = 0, comment = "";
	const skipString = quote => {
		for (i++; i < css.length && css[i] !== quote; i++) if (css[i] === "\\") i++;
		i++;
	};
	/** 读到指定字符（不进入字符串、括号、注释） */
	const readUntil = stops => {
		const start = i;
		let depth = 0;
		while (i < css.length) {
			const c = css[i];
			if (c === '"' || c === "'") skipString(c);
			else if (css.startsWith("/*", i)) i = css.indexOf("*/", i) + 2;
			else {
				if (c === "(") depth++;
				else if (c === ")") depth--;
				else if (!depth && stops.includes(c)) break;
				i++;
			}
		}
		return css.slice(start, i);
	};
	while (i < css.length) {
		if (/\s/.test(css[i])) {
			i++;
			continue;
		}
		if (css.startsWith("/*", i)) {
			const end = css.indexOf("*/", i) + 2;
			comment = css.slice(i, end);
			i = end;
			continue;
		}
		const start = i;
		const head = readUntil("{;");
		if (css[i] === ";") {
			i++;
			nodes.push({ type: "raw", text: css.slice(start, i), comment });
		} else if (head.trimStart().startsWith("@")) {
			let depth = 0;
			do {
				readUntil("{}");
				depth += css[i] === "{" ? 1 : -1;
				i++;
			} while (depth);
			nodes.push({ type: "raw", text: css.slice(start, i), comment });
		} else {
			i++;
			const decls = [];
			while (css[i] !== "}") {
				const text = readUntil(";}").replace(/\/\*[\s\S]*?\*\//g, "").trim();
				if (css[i] === ";") i++;
				if (!text) continue;
				const colon = text.indexOf(":");
				const prop = text.slice(0, colon).trim();
				decls.push({ prop: prop.startsWith("--") ? prop : prop.toLowerCase(), value: text.slice(colon + 1).trim().replace(/\s+/g, " ") });
			}
			i++;
			nodes.push({ type: "rule", selector: normalizeSelector(head), decls, comment });
		}
		comment = "";
	}
	return nodes;
}

const normalizeSelector = s =>
	s
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.split(/,(?![^(]*\))/)
		.map(x => x.trim().replace(/\s+/g, " "))
		.join(",\n");

export function stringify(nodes) {
	return (
		nodes
			.map(n => (n.comment ? `${n.comment}\n` : "") + (n.type === "raw" ? n.text : `${n.selector} {\n${n.decls.map(d => `\t${d.prop}: ${d.value};\n`).join("")}}`))
			.join("\n\n") + "\n"
	);
}

/** 选择器的优先级 [id, 类/属性/伪类, 标签/伪元素]，以及它命中的伪元素 */
export function specificity(selector) {
	let s = selector.replace(/"[^"]*"|'[^']*'/g, "");
	const total = [0, 0, 0];
	const pseudo = s.match(/::?(before|after|-webkit-[\w-]+|placeholder|selection|first-line|first-letter)(?![\w-])/)?.[1] ?? "";
	// :not() 和 :is() 取参数里优先级最高的一个；:where() 不计
	for (let m; (m = s.match(/:(not|is|has|where)\(([^()]*)\)/)); ) {
		if (m[1] !== "where") {
			const best = m[2].split(",").map(x => specificity(x).total).sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])[0];
			best.forEach((n, i) => (total[i] += n));
		}
		s = s.replace(m[0], "");
	}
	const take = (re, i) => (s = s.replace(re, () => (total[i]++, " ")));
	take(/#[\w-]+/g, 0);
	take(/\.[\w-]+|\[[^\]]*\]/g, 1);
	take(/::[\w-]+|:(?:before|after|first-line|first-letter)(?![\w-])/g, 2);
	take(/:[\w-]+(?:\([^()]*\))?/g, 1);
	take(/[a-z][\w-]*/gi, 2);
	return { total, pseudo };
}

/** 两条规则的先后次序是否可能影响结果：存在优先级相同、伪元素相同、最后一段又不互斥的选择器 */
export function orderMatters(a, b) {
	const cache = (orderMatters.cache ??= new Map());
	const info = text => {
		if (!cache.has(text)) cache.set(text, text.split(/,(?![^(]*\))/).map(s => ({ ...specificity(s), id: s.trim().split(/[\s>+~]+(?![^(\[]*[)\]])/).at(-1).replace(/:not\([^)]*\)/g, "").match(/#[\w-]+/)?.[0] })));
		return cache.get(text);
	};
	return info(a).some(x => info(b).some(y => x.pseudo === y.pseudo && x.total.every((n, i) => n === y.total[i]) && !(x.id && y.id && x.id !== y.id)));
}

/** 两个属性是否可能互相覆盖：同名、简写与分项（background 与 background-image）、逻辑方向与 inset 等 */
const FAMILIES = [
	["top", "right", "bottom", "left", "inset", "inset-inline", "inset-block"],
	["width", "inline-size", "min-width", "max-width"],
	["height", "block-size", "min-height", "max-height"],
	["font", "line-height"],
	["all"],
];
export function conflicts(a, b) {
	if (a === b || a === "all" || b === "all") return true;
	if (a.startsWith("--") || b.startsWith("--")) return false;
	const plain = p => p.replace(/^-(webkit|moz|ms)-/, "");
	const [x, y] = [plain(a), plain(b)];
	if (x === y || x.startsWith(`${y}-`) || y.startsWith(`${x}-`)) return true;
	return FAMILIES.some(f => f.includes(x) && f.includes(y));
}
