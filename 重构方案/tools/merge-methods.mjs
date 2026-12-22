// 合并六套皮肤里逐字相同的方法（ui/{character,lbtn,skill}/skins/*.js）。
//   · 与 base.js 同名方法完全相同：删掉，直接继承；
//   · 两套以上皮肤完全相同：移到同目录 shared.js，皮肤里改为一行引用。
// “相同”指参数和函数体去掉注释、空白后逐字一致；用到皮肤私有变量（plugin、assetPath 等）的方法不动。
// 用法：node --expose-internals merge-methods.mjs [--write]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const acorn = require("internal/deps/acorn/acorn/dist/acorn"), walk = require("internal/deps/acorn/acorn-walk/dist/walk");
const root = path.resolve(import.meta.dirname, "../../noname/extension/十周年UI/ui");
const write = process.argv.includes("--write");
const PARAMS = ["lib", "game", "ui", "get", "ai", "_status", "app"];

const parse = file => {
	const code = fs.readFileSync(file, "utf8"), comments = [];
	const ast = acorn.parse(code, { ecmaVersion: "latest", sourceType: "module", onComment: (block, t, start, end) => comments.push({ block, start, end }) });
	const creator = ast.body.map(n => n.declaration ?? n).find(n => n.type === "FunctionDeclaration" && /^create\w*Plugin$/.test(n.id.name));
	const returned = creator.body.body.find(n => n.type === "ReturnStatement").argument;
	const object = returned.type === "ObjectExpression" ? returned : creator.body.body.flatMap(n => n.declarations ?? []).find(d => d.id.name === returned.name).init;
	return { file, code, ast, comments, creator, object, name: path.basename(file, ".js") };
};
const normal = (m, n) => {
	let s = "";
	for (let i = n.start; i < n.end; i++) {
		const c = m.comments.find(c => c.start === i);
		if (c) i = c.end - 1;
		else s += m.code[i];
	}
	return s.replace(/\s+/g, " ").replace(/ ?([{}(),;]) ?/g, "$1");
};
/** 函数里用到、但不是自己声明的名字 */
const free = fn => {
	const declared = new Set(["arguments", "undefined"]), used = new Set();
	const bind = p => p && (p.type === "Identifier" ? declared.add(p.name) : p.type === "ObjectPattern" ? p.properties.forEach(q => bind(q.value ?? q.argument)) : p.type === "ArrayPattern" ? p.elements.forEach(bind) : bind(p.left ?? p.argument));
	walk.full(fn, n => {
		if (n.params) n.params.forEach(bind);
		if (n.type === "VariableDeclarator") bind(n.id);
		if (n.type === "CatchClause") bind(n.param);
		if (/^(Function|Class)/.test(n.type) && n.id) declared.add(n.id.name);
		if (n.type === "Identifier") used.add(n.name);
	});
	return [...used].filter(n => !declared.has(n));
};

for (const dir of ["character", "lbtn", "skill"]) {
	const at = path.join(root, dir, "skins");
	const files = fs.readdirSync(at).filter(f => !["index.js", "shared.js", "gskillMixin.js"].includes(f)).map(f => parse(path.join(at, f)));
	const base = files.find(f => f.name === "base"), skins = files.filter(f => f !== base);
	const groups = new Map(), edits = new Map(files.map(f => [f, []]));
	for (const m of files) {
		const imports = new Map(m.ast.body.filter(n => n.type === "ImportDeclaration").flatMap(n => n.specifiers.map(s => [s.local.name, n.source.value])));
		const own = new Set(m.creator.body.body.flatMap(n => (n.declarations ?? []).map(d => d.id.name)));
		m.ast.body.forEach(n => (n.declaration ?? n).declarations?.forEach(d => own.add(d.id.name)));
		m.ast.body.forEach(n => (n.declaration ?? n).type === "FunctionDeclaration" && own.add((n.declaration ?? n).id.name));
		const visit = (object, prefix) => {
			for (const p of object.properties) {
				if (p.type !== "Property" || p.computed) continue;
				const key = prefix + (p.key.name ?? p.key.value);
				if (p.value.type === "ObjectExpression" && !prefix) visit(p.value, key + ".");
				if (!/Function/.test(p.value.type)) continue;
				const names = free(p.value);
				if (names.some(n => own.has(n))) continue;
				const id = key + " " + normal(m, p);
				(groups.get(id) ?? groups.set(id, []).get(id)).push({ m, p, key, needs: names.filter(n => imports.has(n) && !PARAMS.includes(n)).map(n => [n, imports.get(n)]) });
			}
		};
		visit(m.object, "");
	}
	const cut = (m, p, text) => {
		let start = p.start, end = p.end;
		const lead = m.code.slice(0, start).match(/[\t ]*$/)[0].length;
		start -= lead;
		// 连同前面紧挨着的注释
		for (let c; (c = m.comments.find(c => c.end <= start && !m.code.slice(c.end, start).trim() && !/\n\s*\n/.test(m.code.slice(c.end, start)))); ) start = c.start - m.code.slice(0, c.start).match(/[\t ]*$/)[0].length;
		if (m.code[end] === ",") end++;
		if (text === "") end += m.code.slice(end).match(/^[\t ]*\r?\n(?:[\t ]*\r?\n)?/)?.[0].length ?? 0;
		edits.get(m).push({ start, end, text: text && "\t".repeat(lead) + text });
	};
	const shared = [], names = new Set(), imports = new Map();
	let inherited = 0, moved = 0;
	for (const list of [...groups.values()].sort((a, b) => b.length - a.length)) {
		const inBase = list.find(x => x.m === base);
		if (list.length < 2) continue;
		const { m, p, key, needs } = list[0];
		if (inBase) {
			// 嵌套对象（click 等）要看它有没有展开 base 的同名对象，这里只处理最外层
			if (key.includes(".")) continue;
			for (const x of list) if (x.m !== base) cut(x.m, x.p, ""), inherited++;
			continue;
		}
		if (m.code.slice(p.start, p.end).split("\n").length < 5) continue;
		const name = key.replace(/\.(\w)/, (_, c) => c.toUpperCase());
		if (names.has(name)) continue;
		names.add(name);
		needs.forEach(([n, from]) => (imports.get(from) ?? imports.set(from, new Set()).get(from)).add(n));
		let doc = m.comments.filter(c => c.end <= p.start && !m.code.slice(c.end, p.start).trim()).at(-1);
		const indent = key.includes(".") ? /^\t/gm : /^$/gm;
		const last = key.split(".").at(-1);
		let text = m.code.slice(p.start, p.end);
		if (name !== last) text = p.method ? text.replace(last, name) : text.replace(last, name);
		shared.push(("\t\t" + (doc ? m.code.slice(doc.start, doc.end) + "\n" + (key.includes(".") ? "\t\t\t" : "\t\t") : "") + text + ",").replace(key.includes(".") ? /\n\t/g : /$^/g, "\n"));
		for (const x of list) cut(x.m, x.p, `${last}: shared.${name},`), moved++;
	}
	const Title = dir[0].toUpperCase() + dir.slice(1);
	const users = skins.filter(m => edits.get(m).some(e => e.text.includes("shared.")));
	for (const m of skins) {
		let code = m.code;
		for (const e of edits.get(m).sort((a, b) => b.start - a.start)) code = code.slice(0, e.start) + e.text + code.slice(e.end);
		if (users.includes(m)) {
			code = code.replace(/(import \{ createBase\w+ \} from "\.\/base\.js";\n)/, `$1import { createShared${Title}Parts } from "./shared.js";\n`);
			code = code.replace(/(\n\tconst base = createBase\w+\([^)]*\);\n)/, `$1\tconst shared = createShared${Title}Parts(lib, game, ui, get, ai, _status, app);\n`);
			if (!code.includes("const shared = ") || !code.includes('from "./shared.js"')) throw new Error("没能插入 shared：" + m.file);
		}
		if (write) fs.writeFileSync(m.file, code);
	}
	const head = [...imports].map(([from, set]) => `import { ${[...set].sort().join(", ")} } from "${from}";\n`).join("");
	const text = `/**\n * @fileoverview 多套皮肤逐字相同的方法，只在这里写一份\n * 皮肤用 \`方法名: shared.方法名\` 引用；要改某一套的行为，在那套皮肤里写自己的版本即可。\n */\n${head}${head && "\n"}export function createShared${Title}Parts(lib, game, ui, get, ai, _status, app) {\n\treturn {\n${shared.join("\n\n")}\n\t};\n}\n`;
	if (write && shared.length) fs.writeFileSync(path.join(at, "shared.js"), text);
	console.log(`${dir}：改为继承 ${inherited} 处，移到 shared.js ${shared.length} 个方法（替换 ${moved} 处）：${[...names].join("、")}`);
}
