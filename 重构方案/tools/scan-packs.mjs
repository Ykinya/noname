// 扫描武将包之间的依赖，判断能否按需加载。在真实页面里读取引擎实际拿到的数据，不靠猜文件格式。
// 用法：node scan-packs.mjs [--json 输出文件]
//   强依赖：缺了就会报错或技能失效（武将自带、inherit、group、直接读取 lib.skill.X 等）
//   弱依赖：只是提到名字（hasSkill 判断、语音借用、AI 参考），缺了通常只是少一个效果
import fs from "node:fs";
import path from "node:path";
import { launch, prepare } from "../tests/lib/browser.mjs";
import { createSite } from "../tests/lib/site.mjs";

const code = path.resolve(import.meta.dirname, "../../noname"), media = process.env.GAME_DIR ?? "D:/claude/noname";
const site = await createSite({ code, media, extensions: [] });
const page = await launch({ images: false });
await prepare(page, site.url, { mode: "identity" });
await page.goto(`${site.url}/?play=1`);
await page.until("_status.imchoosing", "开局", 40_000);
const data = JSON.parse(
	await page.run(
		`
	const packs = {};
	for (const name of lib.config.all.characters) {
		const pack = lib.imported?.character?.[name] ?? lib.imported?.character?.[name.replace(/\\W/g, "")];
		if (pack) packs[name] = pack;
		else throw new Error("没有读到武将包 " + name + "，已有：" + Object.keys(lib.imported?.character ?? {}));
	}
	const owner = {}, chars = {}, cards = {};
	for (const [name, p] of Object.entries(packs)) {
		for (const s of Object.keys(p.skill ?? {})) owner[s] ??= name;
		for (const c of Object.keys(p.character ?? {})) chars[c] ??= name;
		for (const c of Object.keys(p.card ?? {})) cards[c] ??= name;
	}
	const edges = {}; // from → to → { strong: Set, weak: Set }
	const add = (from, to, kind, why) => { if (!to || to === from) return; ((edges[from] ??= {})[to] ??= { strong: new Set(), weak: new Set() })[kind].add(why); };
	const list = x => (Array.isArray(x) ? x.flat(9) : x == null ? [] : [x]).filter(s => typeof s === "string");
	const source = (o, depth = 0, seen = new Set()) => { if (o == null || depth > 6) return ""; if (typeof o === "function") return o.toString(); if (typeof o === "string") return JSON.stringify(o); if (typeof o !== "object" || seen.has(o)) return ""; seen.add(o); let s = ""; for (const k of Object.keys(o)) { try { s += k + ":" + source(o[k], depth + 1, seen) + ","; } catch {} } return s; };
	for (const [name, p] of Object.entries(packs)) {
		for (const [c, info] of Object.entries(p.character ?? {})) for (const s of list(info.skills ?? info[3])) add(name, owner[s], "strong", "武将 " + c + " 的技能 " + s);
		for (const [s, info] of Object.entries(p.skill ?? {})) {
			if (!info || typeof info !== "object") continue;
			for (const key of ["inherit", "group", "global", "sourceSkill"]) for (const t of list(info[key])) add(name, owner[t], "strong", s + "." + key + " → " + t);
			for (const t of list(info.derivation)) add(name, owner[t] ?? chars[t] ?? cards[t], "weak", s + " 衍生 " + t);
			const text = source(info);
			for (const m of text.matchAll(/lib\\.skill\\.([A-Za-z_]\\w*)|lib\\.skill\\[["']([^"']+)["']\\]|(?:addSkills?|addTempSkills?|addAdditionalSkills?|useSkill|changeSkills?|getInfo|get\\.info)\\(\\s*\\[?["']([^"']+)["']/g)) { const t = m[1] ?? m[2] ?? m[3]; add(name, owner[t], "strong", s + " 使用 " + t); }
			for (const m of text.matchAll(/lib\\.card\\.([A-Za-z_]\\w*)|(?:createCard|gainMaxHp|cardName:|name:)\\s*\\(?["']([^"']+)["']/g)) { const t = m[1] ?? m[2]; if (cards[t]) add(name, cards[t], "strong", s + " 使用卡牌 " + t); }
			for (const m of text.matchAll(/["']([A-Za-z_]\\w{2,})["']/g)) if (owner[m[1]] && !["strong"].some(k => edges[name]?.[owner[m[1]]]?.[k].has(s + " 使用 " + m[1]))) add(name, owner[m[1]], "weak", s + " 提到 " + m[1]);
		}
	}
	// 引擎其余部分直接用到的技能：武将包不在时同样会缺
	const outside = {};
	for (const [label, files] of Object.entries(${JSON.stringify({ 模式: fs.readdirSync(path.join(code, "mode")).filter(f => f.endsWith(".js")).map(f => "/mode/" + f), 卡牌: fs.readdirSync(path.join(code, "card")).filter(f => f.endsWith(".js")).map(f => "/card/" + f), 引擎: ["/noname/library/index.js", "/noname/get/index.js", "/noname/game/index.js", "/noname/library/element/player.js", "/noname/library/element/content.js"] })})) for (const f of files) {
		const text = await (await fetch(f)).text();
		for (const m of text.matchAll(/lib\\.skill\\.([A-Za-z_]\\w*)|addSkills?\\(\\s*["']([^"']+)["']/g)) { const t = m[1] ?? m[2]; if (owner[t] && !new RegExp("^\\\\s*" + t + ": \\\\{", "m").test(text)) (outside[owner[t]] ??= new Set()).add(label + " " + f.split("/").at(-1) + " → " + t); }
	}
	const plain = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v instanceof Set ? [...v] : v && typeof v === "object" ? plain(v) : v]));
	return JSON.stringify({ packs: Object.fromEntries(Object.entries(packs).map(([n, p]) => [n, { characters: Object.keys(p.character ?? {}).length, skills: Object.keys(p.skill ?? {}).length }])), edges: plain(edges), outside: plain(outside), enabled: lib.config.characters, title: Object.fromEntries(Object.keys(packs).map(n => [n, (lib.translate[n + "_character_config"] ?? n).replace(/<[^>]*>/g, "")])) });
	`,
		120_000
	)
);
// 加载耗时：关掉缓存前后都没有意义，直接量解析与执行
const perf = JSON.parse(await page.run(`const e = performance.getEntriesByType("resource").filter(r => /\\/character\\/\\w+\\.js/.test(r.name)); return JSON.stringify({ files: e.length, bytes: e.reduce((n, r) => n + r.decodedBodySize, 0) });`));
await page.close();
site.close();

const size = name => fs.statSync(path.join(code, "character", name + ".js")).size;
const names = Object.keys(data.packs);
const strong = (from, to) => data.edges[from]?.[to]?.strong ?? [];
const closure = start => {
	const seen = new Set([start]), queue = [start];
	for (let n; (n = queue.shift()); ) for (const to of names) if (strong(n, to).length && !seen.has(to)) seen.add(to), queue.push(to);
	return seen;
};
const total = names.reduce((n, p) => n + size(p), 0);
const rows = names.map(n => ({ name: n, title: data.title[n], ...data.packs[n], kb: Math.round(size(n) / 1024), direct: names.filter(t => strong(n, t).length), closure: closure(n) })).map(r => ({ ...r, closureKb: Math.round([...r.closure].reduce((n, p) => n + size(p), 0) / 1024) }));
console.log(`武将包 ${names.length} 个，共 ${(total / 1048576).toFixed(1)} MB；默认启用 ${data.enabled.length} 个`);
console.log("| 武将包 | 武将 | 技能 | 大小 KB | 直接强依赖 | 连带必须加载 | 连带大小 KB |\n|---|---|---|---|---|---|---|");
for (const r of rows) console.log(`| ${r.title}（${r.name}） | ${r.characters} | ${r.skills} | ${r.kb} | ${r.direct.length} | ${r.closure.size}/${names.length} | ${r.closureKb} |`);
const count = kind => Object.values(data.edges).flatMap(o => Object.values(o)).reduce((n, e) => n + e[kind].length, 0);
console.log(`\n跨包强引用 ${count("strong")} 处，弱引用 ${count("weak")} 处；引擎、模式、卡牌直接用到武将包技能 ${Object.values(data.outside).reduce((n, l) => n + l.length, 0)} 处`);
// 互相依赖的最大一团：彼此都在对方的连带范围里
const cluster = rows.map(r => rows.filter(o => r.closure.has(o.name) && o.closure.has(r.name)).map(o => o.name)).toSorted((a, b) => b.length - a.length)[0];
console.log(`互相牵连、无法拆开的最大一组：${cluster.length} 个（${cluster.join("、")}），共 ${(cluster.reduce((n, p) => n + size(p), 0) / 1048576).toFixed(1)} MB`);
if (process.argv.includes("--json")) fs.writeFileSync(process.argv[process.argv.indexOf("--json") + 1], JSON.stringify({ ...data, perf, rows: rows.map(r => ({ ...r, closure: [...r.closure] })) }, null, "\t"));
process.exit(0);
