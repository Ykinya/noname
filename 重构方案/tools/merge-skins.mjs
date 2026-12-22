// 合并十周年 UI 的皮肤样式（一次性工具，结果已提交）。
//   1. player1–6.css 六套共有的声明 → player-base.css，各文件只留差异
//   2. ui/styles/*/window/*.css 里与基础文件重复的声明 → 删除（window 版总是在基础版之后加载）
// 只移动确定不影响层叠的声明：一条声明提前，意味着原来排在它前面、可能覆盖同一属性的声明会反过来排到它后面，
// 只要存在这种情况就原样保留。用法：node merge-skins.mjs
import fs from "node:fs";
import path from "node:path";
import { conflicts, orderMatters, parse, stringify } from "./css.mjs";

const root = path.resolve(import.meta.dirname, "../../noname/extension/十周年UI");
const read = f => parse(fs.readFileSync(path.join(root, f), "utf8"));
const write = (f, nodes, head = "") => fs.writeFileSync(path.join(root, f), head + stringify(nodes.filter(n => n.type === "raw" || n.decls.length)));
const size = f => fs.statSync(path.join(root, f)).size;
const key = (selector, d) => `${selector}\u0000${d.prop}\u0000${d.value}`;

/** 两组声明调换先后，结果是否可能改变。"all" 表示内容不明，一律当作会 */
const clash = (a, b) => a === "all" || b === "all" || (a.important === b.important && conflicts(a.prop, b.prop) && orderMatters(a.selector, b.selector));

/** 同一规则里同名属性写了多次（浏览器兼容写法）时，必须整组一起看 */
const groups = rule => {
	const map = new Map();
	for (const d of rule.decls) map.set(d.prop, [...(map.get(d.prop) ?? []), d]);
	return [...map].map(([prop, list]) => ({ prop, list, selector: rule.selector, important: list.some(d => /!\s*important/.test(d.value)), id: list.map(d => key(rule.selector, d)).join("\u0001") }));
};

function mergePlayers() {
	const files = [1, 2, 3, 4, 5, 6].map(n => `src/styles/player${n}.css`);
	const before = files.reduce((n, f) => n + size(f), 0);
	const sheets = files.map(read);
	// 候选：六个文件里都恰好出现一次的声明组，以及完全相同的 @keyframes 等
	const count = new Map();
	sheets.forEach(nodes => {
		const seen = new Map();
		for (const n of nodes) for (const id of n.type === "raw" ? [n.text] : groups(n).map(g => g.id)) seen.set(id, (seen.get(id) ?? 0) + 1);
		for (const [id, times] of seen) count.set(id, (count.get(id) ?? 0) + (times === 1 ? 1 : -10));
	});
	const common = new Set([...count].filter(([, n]) => n === files.length).map(([id]) => id));
	// 反复检查到稳定：留在原处的声明越多，后面的限制越多
	for (let changed = true; changed; ) {
		changed = false;
		// 一、前面若有留在原处、且会与它争夺同一属性的声明，就不能提前
		for (const nodes of sheets) {
			const staying = new Set();
			for (const n of nodes) {
				if (n.type === "raw") {
					// @media 里的规则可能涉及任何属性：保守起见，它之后的都不提前；@keyframes、@import 不参与层叠
					if (!common.has(n.text) && !/^@(-webkit-)?keyframes|^@import|^@font-face/.test(n.text)) staying.add("all");
					continue;
				}
				for (const g of groups(n)) {
					if (common.has(g.id) && [...staying].some(p => clash(p, g))) {
						common.delete(g.id);
						changed = true;
					}
					if (!common.has(g.id)) staying.add(g);
				}
			}
		}
		if (changed) continue;
		// 二、共有声明之间，若先后会影响结果，它们在六个文件里的先后必须一致
		const orders = sheets.map(nodes => nodes.flatMap(n => (n.type === "raw" ? [] : groups(n).filter(g => common.has(g.id)))));
		const rank = orders.map(o => new Map(o.map((g, k) => [g.id, k])));
		orders[0].forEach((a, x) => {
			for (const b of orders[0].slice(x + 1)) {
				if (common.has(a.id) && common.has(b.id) && clash(a, b) && rank.some(r => r.get(a.id) > r.get(b.id))) {
					common.delete(b.id);
					changed = true;
				}
			}
		});
	}
	const base = sheets[0].map(n => (n.type === "raw" ? { ...n, keep: common.has(n.text) } : { ...n, decls: groups(n).filter(g => common.has(g.id)).flatMap(g => g.list) })).filter(n => n.type === "rule" || n.keep);
	const imports = base.filter(n => n.type === "raw" && n.text.startsWith("@import"));
	write("src/styles/player-base.css", [...imports, ...base.filter(n => !imports.includes(n))], "/* 六套皮肤共有的角色框样式。各套皮肤的差异在 player1–6.css，必须在本文件之后加载。 */\n\n");
	sheets.forEach((nodes, i) => write(files[i], nodes.filter(n => n.type === "rule" || !common.has(n.text)).map(n => (n.type === "raw" ? n : { ...n, decls: groups(n).filter(g => !common.has(g.id)).flatMap(g => g.list) }))));
	const after = files.reduce((n, f) => n + size(f), 0) + size("src/styles/player-base.css");
	console.log(`player1–6：${before} → ${after} 字节（基础文件 ${size("src/styles/player-base.css")}），提取 ${common.size} 组共有声明`);
}

function mergeWindows() {
	for (const kind of ["lbtn", "skill"])
		for (const skin of ["baby", "codename", "online", "shizhounian", "shousha", "xinsha"]) {
			const [baseFile, windowFile] = [`ui/styles/${kind}/${skin}.css`, `ui/styles/${kind}/window/${skin}.css`];
			const base = read(baseFile), nodes = read(windowFile);
			const before = size(windowFile);
			// 基础版里，每个声明组最后一次出现的位置，以及它之后可能争夺同一属性的声明
			const flat = base.flatMap(n => (n.type === "raw" ? [{ id: n.text, all: !/^@(-webkit-)?keyframes|^@import|^@font-face/.test(n.text) }] : groups(n)));
			const last = new Map(flat.map((x, i) => [x.id, i]));
			let removed = 0;
			// 能删的条件：基础版已有完全相同的声明；且基础版中在它之后、window 版中在它之前，都没有会争夺同一属性的声明
			const staying = [];
			const redundant = g => last.has(g.id) && !flat.slice(last.get(g.id) + 1).some(x => x.all || (x.prop && clash(x, g))) && !staying.some(p => clash(p, g));
			const result = nodes.map(n => {
				if (n.type === "raw") {
					if (/^@(-webkit-)?keyframes/.test(n.text) && last.has(n.text)) return removed++, null;
					if (!/^@(-webkit-)?keyframes|^@import|^@font-face/.test(n.text)) staying.push("all");
					return n;
				}
				const decls = groups(n).flatMap(g => {
					if (redundant(g)) return removed++, [];
					staying.push(g);
					return g.list;
				});
				return { ...n, decls };
			}).filter(Boolean);
			write(windowFile, result);
			console.log(`${windowFile}：${before} → ${size(windowFile)} 字节，去掉 ${removed} 组重复声明`);
		}
}

mergePlayers();
mergeWindows();
