// 裁剪十周年 UI 里确认没有引用的代码。只做能证明不影响执行的删除：
//   1. 从入口走不到的模块文件；
//   2. 没有任何模块导入、本文件里也没有再出现的顶层函数和纯数据常量；
//   3. 没有用到的导入名、没人要的转发导出。
// 判断“用到”时宁可多算：名字只要在注释以外的任何地方出现（包括字符串、属性名）就算用到。
// 用法：node --expose-internals prune.mjs [--write]   （语法解析器用 Node 自带的 acorn）
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const acorn = createRequire(import.meta.url)("internal/deps/acorn/acorn/dist/acorn");
const write = process.argv.includes("--write");
const root = path.resolve(import.meta.dirname, "../../noname/extension/十周年UI");
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const names = ["extension.js", ...["src", "ui"].flatMap(d => walk(path.join(root, d)).map(f => path.relative(root, f).replaceAll("\\", "/")))].filter(f => f.endsWith(".js") && !f.startsWith("src/libs/"));
const source = new Map(names.map(f => [f, fs.readFileSync(path.join(root, f), "utf8")]));
const original = new Map(source);
const log = [];

const load = file => {
	const code = source.get(file), comments = [];
	const ast = acorn.parse(code, { ecmaVersion: "latest", sourceType: "module", onComment: (block, text, start, end) => comments.push({ block, start, end }) });
	// 抹掉注释后的代码，位置不变
	const bare = [...code];
	for (const c of comments) for (let i = c.start; i < c.end; i++) if (bare[i] !== "\n") bare[i] = " ";
	return { file, code, ast, comments, bare: bare.join("") };
};
const target = (file, spec) => path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
const count = (text, name) => (text.match(new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g")) ?? []).length;
const idName = n => n.name ?? n.value;

/** 求值没有副作用的表达式 */
const pure = n =>
	!n ||
	["Literal", "FunctionExpression", "ArrowFunctionExpression", "Identifier"].includes(n.type) ||
	(n.type === "TemplateLiteral" && n.expressions.every(pure)) ||
	(n.type === "UnaryExpression" && n.operator !== "delete" && pure(n.argument)) ||
	(n.type === "BinaryExpression" && pure(n.left) && pure(n.right)) ||
	(n.type === "ArrayExpression" && n.elements.every(e => e?.type !== "SpreadElement" && pure(e))) ||
	(n.type === "ObjectExpression" && n.properties.every(p => p.type === "Property" && (!p.computed || pure(p.key)) && pure(p.value))) ||
	(n.type === "NewExpression" && ["Map", "Set", "WeakMap", "WeakSet"].includes(n.callee.name) && n.arguments.every(pure)) ||
	(n.type === "CallExpression" && n.callee.type === "MemberExpression" && n.callee.object.name === "Object" && n.callee.property.name === "freeze" && n.arguments.every(pure));
const inert = ast => ast.body.every(n => /^(Import|Export(All|Named)Declaration$|Function)/.test(n.type) && !(n.declaration?.type === "ClassDeclaration") && (n.declaration?.type !== "VariableDeclaration" || n.declaration.declarations.every(d => pure(d.init))) || (n.type === "VariableDeclaration" && n.declarations.every(d => pure(d.init))));

/** 删除一段代码，连同紧贴在它前面的文档注释和多出来的空行 */
const cut = (m, node) => {
	let start = node.start;
	const doc = m.comments.filter(c => c.end <= start && !m.code.slice(c.end, start).trim() && !/\n\s*\n/.test(m.code.slice(c.end, start))).at(-1);
	if (doc?.block && !m.code.slice(doc.start, doc.end).includes("@fileoverview")) start = doc.start;
	let end = node.end;
	while (m.code[end] === ";" || m.code[end] === "\r") end++;
	if (m.code[end] === "\n") end++;
	if (m.code[end] === "\n" || m.code.startsWith("\r\n", end)) end += m.code[end] === "\r" ? 2 : 1;
	return { start, end, text: "" };
};

for (let round = 1, changed = true; changed; round++) {
	changed = false;
	const mods = new Map([...source.keys()].map(f => [f, load(f)]));
	const edges = new Map(), wanted = new Map(), indirect = new Set();
	const want = (file, name) => (wanted.get(file) ?? wanted.set(file, new Set()).get(file)).add(name);
	for (const m of mods.values()) {
		const out = new Set();
		edges.set(m.file, out);
		for (const n of m.ast.body) {
			if (!n.source || !String(n.source.value).startsWith(".")) continue;
			const to = target(m.file, n.source.value);
			out.add(to);
			if (n.type === "ExportAllDeclaration") want(to, "*all");
			for (const s of n.specifiers ?? []) want(to, s.type === "ImportNamespaceSpecifier" ? "*" : s.type === "ImportDefaultSpecifier" ? "default" : idName(s.imported ?? s.local));
		}
		for (const [, spec] of m.bare.matchAll(/\bimport\(\s*["'`](\.[^"'`$]+)["'`]/g)) out.add(target(m.file, spec)), want(target(m.file, spec), "*");
		for (const [, dir] of m.bare.matchAll(/\bimport\([^`"')]*`(\.[^`$]*\/)\$\{/g)) for (const f of names) if (path.posix.dirname(f) + "/" === target(m.file, dir)) out.add(f), want(f, "*");
		for (const [, f] of m.bare.matchAll(/["'`/]((?:src|ui)\/[\w\-/]+\.js)["'`]/g)) out.add(f), want(f, "*");
	}
	// 转发一切（export *）的文件：名字有没有人要，得问所有上游
	const isWanted = (file, name, seen = new Set()) => {
		if (seen.has(file)) return false;
		seen.add(file);
		const w = wanted.get(file);
		if (file === "extension.js" || w?.has(name) || w?.has("*")) return true;
		if (!w?.has("*all")) return false;
		return [...mods.values()].some(m => m.ast.body.some(n => n.type === "ExportAllDeclaration" && target(m.file, n.source.value) === file && isWanted(m.file, name, seen)));
	};
	const reached = new Set();
	const visit = f => mods.has(f) && !reached.has(f) && (reached.add(f), edges.get(f).forEach(visit));
	visit("extension.js");
	for (const f of [...source.keys()]) if (!reached.has(f)) source.delete(f), log.push(`删除文件 ${f}（${original.get(f).split("\n").length} 行）`), (changed = true);
	if (changed) continue;

	for (const m of mods.values()) {
		const edits = [], live = name => count(m.bare, name) > 1;
		for (const n of m.ast.body) {
			if (n.type === "ImportDeclaration" && n.specifiers.length) {
				const keep = n.specifiers.filter(s => live(s.local.name));
				if (keep.length === n.specifiers.length) continue;
				const relative = String(n.source.value).startsWith(".");
				if (!keep.length && relative && !inert(mods.get(target(m.file, n.source.value))?.ast ?? { body: [{ type: "?" }] })) edits.push({ start: n.start, end: n.end, text: `import ${n.source.raw};` });
				else if (!keep.length) edits.push(cut(m, n));
				else {
					const part = s => m.code.slice(s.start, s.end);
					const named = keep.filter(s => s.type === "ImportSpecifier").map(part), other = keep.filter(s => s.type !== "ImportSpecifier").map(part);
					edits.push({ start: n.start, end: n.end, text: `import ${[...other, ...(named.length ? [`{ ${named.join(", ")} }`] : [])].join(", ")} from ${n.source.raw};` });
				}
				log.push(`${m.file}：去掉没用到的导入 ${n.specifiers.filter(s => !keep.includes(s)).map(s => s.local.name).join("、")}`);
				continue;
			}
			if (n.type === "ExportNamedDeclaration" && !n.declaration) {
				const keep = n.specifiers.filter(s => isWanted(m.file, idName(s.exported)));
				if (keep.length === n.specifiers.length) continue;
				const src = n.source ? ` from ${n.source.raw}` : "";
				if (keep.length) edits.push({ start: n.start, end: n.end, text: `export { ${keep.map(s => m.code.slice(s.start, s.end)).join(", ")} }${src};` });
				else if (n.source && !inert(mods.get(target(m.file, n.source.value)).ast)) edits.push({ start: n.start, end: n.end, text: `import ${n.source.raw};` });
				else edits.push(cut(m, n));
				log.push(`${m.file}：去掉没人要的转发 ${n.specifiers.filter(s => !keep.includes(s)).map(s => idName(s.exported)).join("、")}`);
				continue;
			}
			const exported = n.type === "ExportNamedDeclaration", d = exported ? n.declaration : n;
			const ids = d.type === "FunctionDeclaration" ? [d.id.name] : d.type === "VariableDeclaration" && d.declarations.every(x => x.id.type === "Identifier" && pure(x.init)) ? d.declarations.map(x => x.id.name) : null;
			if (!ids) continue;
			// 函数自己递归调用自己不算被用到
			const outside = m.bare.slice(0, n.start) + m.bare.slice(n.end);
			if (ids.some(name => count(outside, name) || (exported && isWanted(m.file, name)))) continue;
			edits.push(cut(m, n));
			log.push(`${m.file}：删除 ${ids.join("、")}`);
		}
		if (!edits.length) continue;
		let code = m.code;
		for (const e of edits.sort((a, b) => b.start - a.start)) code = code.slice(0, e.start) + e.text + code.slice(e.end);
		source.set(m.file, code);
		changed = true;
	}
	if (round > 30) throw new Error("没有收敛");
}

console.log(log.join("\n"));
const size = map => [...map.values()].reduce((n, s) => n + s.split("\n").length, 0);
console.log(`\n${original.size} → ${source.size} 个文件，${size(original)} → ${size(source)} 行`);
if (write) for (const [f, code] of original) {
	if (!source.has(f)) fs.rmSync(path.join(root, f));
	else if (source.get(f) !== code) fs.writeFileSync(path.join(root, f), source.get(f));
}
