// 静态检查十周年 UI 的模块：导入的文件和名字都存在；并列出没有被任何入口用到的文件与导出。
// 用法：node modules.mjs [--unused]
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../../../noname/extension/十周年UI");
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const rel = file => path.relative(root, file).replaceAll("\\", "/");
const files = ["extension.js", ...["src", "ui"].flatMap(d => walk(path.join(root, d)).map(rel))].filter(f => f.endsWith(".js") && !f.startsWith("src/libs/"));
const strip = code => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

const modules = new Map();
for (const file of files) {
	const code = strip(fs.readFileSync(path.join(root, file), "utf8"));
	const exports = new Set(), imports = [], stars = [];
	const target = s => path.posix.normalize(path.posix.join(path.posix.dirname(file), s));
	const names = s => s.split(",").map(x => x.trim()).filter(Boolean).map(x => x.split(/\s+as\s+/).map(y => y.trim()));
	for (const [, clause, from] of code.matchAll(/\bimport\s+([\w$*{}\s,]+?)\s+from\s*["']([^"']+)["']/g)) {
		if (!from.startsWith(".")) continue;
		const braces = clause.match(/\{([^}]*)\}/);
		const list = braces ? names(braces[1]).map(([n]) => n) : [];
		const head = clause.replace(/\{[^}]*\}/, "").replace(/,/g, "").trim();
		if (head.startsWith("*")) list.push("*");
		else if (head) list.push("default");
		imports.push({ from: target(from), names: list });
	}
	for (const [, from] of code.matchAll(/\bimport\s*["'](\.[^"']+)["']/g)) imports.push({ from: target(from), names: [] });
	for (const [, from] of code.matchAll(/\bimport\(\s*["'`](\.[^"'`$]+)["'`]\s*\)/g)) imports.push({ from: target(from), names: ["*"] });
	// 拼接出来的动态导入 import(`./${皮肤}.js`)：同目录的文件都可能用到
	for (const [, dir] of code.matchAll(/\bimport\(\s*`(\.[^`$]*\/)\$\{[^}]+\}\.js`\s*\)/g)) {
		const base = target(dir);
		for (const f of files) if (path.posix.dirname(f) + "/" === base && f !== file) imports.push({ from: f, names: ["*"] });
	}
	// 以字符串给出的脚本路径（Worker、script 标签）
	for (const [, from] of code.matchAll(/["'`/]((?:src|ui)\/[\w\-/]+\.js)["'`]/g)) if (files.includes(from) && from !== file) imports.push({ from, names: ["*"] });
	for (const [, list, from] of code.matchAll(/\bexport\s*\{([^}]*)\}(?:\s*from\s*["']([^"']+)["'])?/g)) {
		for (const [n, as] of names(list)) exports.add(as ?? n);
		if (from?.startsWith(".")) imports.push({ from: target(from), names: names(list).map(([n]) => n), reexport: names(list).map(([n, as]) => as ?? n) });
	}
	for (const [, from] of code.matchAll(/\bexport\s*\*\s*from\s*["']([^"']+)["']/g)) stars.push(target(from));
	for (const [, name] of code.matchAll(/\bexport\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([\w$]+)/g)) exports.add(name);
	if (/\bexport\s+default\b/.test(code)) exports.add("default");
	modules.set(file, { exports, imports, stars, code });
}
const allExports = (file, seen = new Set()) => {
	if (seen.has(file) || !modules.has(file)) return new Set();
	seen.add(file);
	const m = modules.get(file);
	return new Set([...m.exports, ...m.stars.flatMap(s => [...allExports(s, seen)])]);
};
let bad = 0;
for (const [file, m] of modules) {
	for (const { from, names } of m.imports) {
		if (!modules.has(from)) {
			if (!fs.existsSync(path.join(root, from))) bad++, console.log(`✖ ${file}：找不到 ${from}`);
			continue;
		}
		const available = allExports(from);
		for (const n of names) if (n !== "*" && !available.has(n)) bad++, console.log(`✖ ${file}：${from} 没有导出 ${n}`);
	}
	for (const s of m.stars) if (!modules.has(s)) bad++, console.log(`✖ ${file}：找不到 ${s}`);
}
console.log(`${modules.size} 个模块，导入导出错误 ${bad} 处`);

if (process.argv.includes("--unused")) {
	// 从入口出发，标记真正用到的文件和名字
	const reached = new Set(), used = new Set();
	const visit = file => {
		if (reached.has(file) || !modules.has(file)) return;
		reached.add(file);
		for (const i of modules.get(file).imports) visit(i.from);
		modules.get(file).stars.forEach(visit);
	};
	visit("extension.js");
	const resolve = (file, name, seen = new Set()) => {
		if (seen.has(file + name) || !modules.has(file)) return;
		seen.add(file + name);
		const m = modules.get(file);
		if (name === "*") return allExports(file).forEach(n => resolve(file, n, seen));
		used.add(`${file}#${name}`);
		for (const i of m.imports) if (i.reexport?.includes(name)) resolve(i.from, i.names[i.reexport.indexOf(name)], seen);
		if (!m.exports.has(name)) m.stars.forEach(s => resolve(s, name, seen));
	};
	resolve("extension.js", "*");
	for (const file of reached) for (const i of modules.get(file).imports) if (!i.reexport) i.names.forEach(n => resolve(i.from, n));
	const orphans = files.filter(f => !reached.has(f));
	console.log(`\n没有被入口引用的文件：${orphans.length}`);
	orphans.forEach(f => console.log("  ", f));
	const idle = [];
	for (const file of reached) for (const n of modules.get(file).exports) if (!used.has(`${file}#${n}`)) {
		const inside = (modules.get(file).code.match(new RegExp(`(?<![\\w$])${n.replace(/\$/g, "\\$")}(?![\\w$])`, "g")) ?? []).length;
		idle.push({ file, name: n, inside });
	}
	console.log(`\n没有被其他模块使用的导出：${idle.length}（“自用”表示本文件内还在用，只是不必导出）`);
	for (const { file, name, inside } of idle) console.log(`   ${inside > 1 ? "自用" : "无用"}  ${file}  ${name}`);
}
process.exit(bad ? 1 : 0);
