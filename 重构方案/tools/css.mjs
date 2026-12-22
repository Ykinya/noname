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
