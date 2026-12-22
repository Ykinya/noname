// 检查广播给其他玩家的函数：引擎把函数源码发过去执行，所以函数里不能引用本文件的变量，只能用参数和引擎对象。
// 用法：node --expose-internals broadcast.mjs [游戏目录]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const acorn = require("internal/deps/acorn/acorn/dist/acorn"), walk = require("internal/deps/acorn/acorn-walk/dist/walk");
const root = path.join(path.resolve(process.argv[2] ?? path.join(import.meta.dirname, "../../../noname")), "extension/十周年UI");
const list = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? list(path.join(dir, e.name)) : [path.join(dir, e.name)]));
/** 接收方执行时能用的名字 */
const AVAILABLE = new Set(["lib", "game", "ui", "get", "ai", "_status", "window", "document", "undefined", "arguments", "Object", "Array", "Math", "JSON", "Promise", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "console", "Number", "String", "Boolean", "Map", "Set", "Date", "NaN", "Infinity", "Image", "parseInt", "parseFloat", "isNaN", "getComputedStyle", "Element", "HTMLElement", "decadeUI", "Symbol", "globalThis", "eval"]);

/** 引擎会按引用把这些函数发给其他玩家，例如 send(game.over, …) */
const SENT_BY_ENGINE = { over: "game", trySkillAudio: "game", tryDieAudio: "game", logv: "game", showIdentity: "game", clear: "ui" };

let checked = 0, bad = 0;
for (const file of [...list(path.join(root, "src")), ...list(path.join(root, "ui"))].filter(f => f.endsWith(".js") && !f.includes(`${path.sep}libs${path.sep}`))) {
	const code = fs.readFileSync(file, "utf8");
	const ast = acorn.parse(code, { ecmaVersion: "latest", sourceType: "module", locations: true });
	const functions = new Map(ast.body.map(n => n.declaration ?? n).filter(n => n.type === "FunctionDeclaration").map(n => [n.id.name, n]));
	walk.full(ast, call => {
		const to = call.type === "AssignmentExpression" && call.left.type === "MemberExpression" ? call.left : null;
		if (to && SENT_BY_ENGINE[to.property.name] === to.object.name && to.object.name) return inspect(call.right.type === "Identifier" ? functions.get(call.right.name) : call.right, call);
		if (call.type === "FunctionDeclaration" && call.id.name === "gameLogv") return inspect(call, call);
		if (call.type !== "CallExpression" || call.callee.type !== "MemberExpression" || !["broadcast", "broadcastAll", "send"].includes(call.callee.property.name)) return;
		const first = call.arguments[0];
		inspect(first?.type === "Identifier" ? functions.get(first.name) : first, call);
	});
	function inspect(fn, call) {
		if (!/Function/.test(fn?.type ?? "")) return;
		checked++;
		const declared = new Set(), used = new Set();
		const bind = p => p && (p.type === "Identifier" ? declared.add(p.name) : p.type === "ObjectPattern" ? p.properties.forEach(q => bind(q.value ?? q.argument)) : p.type === "ArrayPattern" ? p.elements.forEach(bind) : bind(p.left ?? p.argument));
		walk.full(fn, n => {
			n.params?.forEach(bind);
			if (n.type === "VariableDeclarator") bind(n.id);
			if (n.type === "CatchClause") bind(n.param);
			if (n.type === "FunctionDeclaration") declared.add(n.id.name);
			if (n.type === "Identifier") used.add(n.name);
		});
		// acorn-walk 只把真正的变量引用当作 Identifier 访问，属性名不会混进来
		const missing = [...used].filter(n => !declared.has(n) && !AVAILABLE.has(n));
		if (!missing.length) return;
		bad++;
		console.log(`✖ ${path.relative(root, file).replaceAll("\\", "/")}:${call.loc.start.line} 引用了接收方没有的 ${missing.join("、")}`);
	}
}
console.log(`${bad ? "✖" : "✔"} 检查了 ${checked} 处广播，有问题 ${bad} 处`);
process.exit(bad ? 1 : 0);
