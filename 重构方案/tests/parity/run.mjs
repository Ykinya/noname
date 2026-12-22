// 结算对照：同一个随机种子的全 AI 对局，在两种环境下各跑一遍，逐行比较结算日志。
// 用法：node run.mjs --games 200 --workers 10 --a off --b new
//   --seed 起始种子  --verbose 1 打印分叉处  --probe 文件 插入排查代码
//   环境：off = 关闭十周年 UI；new = 当前分支的十周年 UI；old = 原版十周年 UI
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map(s => s.trim().split(/\s+/)));
const repo = path.resolve(import.meta.dirname, "../../..");
const media = process.env.GAME_DIR ?? "D:/claude/noname";
const games = Number(args.games ?? 10), first = Number(args.seed ?? 1), speed = Number(args.speed ?? 40), timeout = Number(args.timeout ?? 60) * 1000;
const workers = Math.min(games, Number(args.workers ?? Math.max(1, Math.floor(os.availableParallelism() / 2))));
const out = path.resolve(args.out ?? path.join(os.tmpdir(), "noname-parity"));
const environments = {
	off: { code: path.join(repo, "noname"), extensions: [], themed: false },
	new: { code: path.join(repo, "noname"), extensions: ["十周年UI"], themed: true },
	old: { code: media, extensions: ["十周年UI"], overlay: false, themed: true },
};
const names = [args.a ?? "off", args.b ?? "new"];
// --probe 文件：排查差异时，在开局处插入一段代码，可用 record.log.push 追加日志
const inject = fs.readFileSync(path.join(import.meta.dirname, "inject.js"), "utf8").replace("/* __PROBE__ */", () => (args.probe ? fs.readFileSync(args.probe, "utf8") : ""));
/** 种子决定模式和人数，覆盖常用玩法 */
// 十周年 UI 的“官方势力”选项默认开启，会让部分武将重新选势力。这是它有意提供的规则改动，对照时关掉
const config = { extension_十周年UI_shiliyouhua: false };
const setups = [
	{ mode: "identity", modeConfig: { identity: { player_number: "8", identity_mode: "normal", double_character: false } } },
	{ mode: "identity", modeConfig: { identity: { player_number: "5", identity_mode: "normal", double_character: false } } },
	{ mode: "doudizhu", modeConfig: {} },
	{ mode: "identity", modeConfig: { identity: { player_number: "8", identity_mode: "normal", double_character: true } } },
];
fs.mkdirSync(out, { recursive: true });

const sites = {};
for (const name of new Set(names)) sites[name] = await createSite({ ...environments[name], media });

async function play(page, site, seed, state) {
	const setup = setups[seed % setups.length];
	const key = JSON.stringify(setup);
	if (state.key !== key) {
		if (state.script) await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: state.script });
		state.script = null;
		await prepare(page, site.url, { ...setup, config });
		state.key = key;
	}
	if (state.script) await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: state.script });
	state.script = (await page.preload(inject.replaceAll("__SEED__", seed).replaceAll("__SPEED__", speed))).identifier;
	await page.goto(`${site.url}/?play=1&seed=${seed}`);
	const start = Date.now();
	let last = 0, lastChange = Date.now();
	for (;;) {
		await new Promise(r => setTimeout(r, 150));
		const brief = (await page.send("Runtime.evaluate", { expression: "window.__parity && JSON.stringify([__parity.log.length, __parity.done, __parity.errors.length])", returnByValue: true }).catch(() => null))?.result?.value;
		const [length, done] = brief ? JSON.parse(brief) : [0, null];
		if (length !== last) (last = length), (lastChange = Date.now());
		const stuck = Date.now() - lastChange > 15_000 && Date.now() - start > 20_000;
		if (done !== null || stuck || Date.now() - start > timeout) {
			const result = JSON.parse((await page.send("Runtime.evaluate", { expression: "JSON.stringify(window.__parity ?? {log:[],errors:['页面没有加载']})", returnByValue: true })).result.value);
			result.state = done !== null ? "完成" : stuck ? "卡住" : "超时";
			result.seconds = (Date.now() - start) / 1000;
			if (result.state !== "完成") result.event = (await page.send("Runtime.evaluate", { expression: "(()=>{let e=window.__engine?._status.event,a=[];while(e&&a.length<8){a.push(e.name+':'+e.step+(e.skill?'/'+e.skill:'')+(e.player?'@'+e.player.name1:''));e=e.parent}return a.join(' < ')+' paused='+window.__engine?._status.paused+'/'+window.__engine?._status.paused2+' choosing='+window.__engine?._status.imchoosing})()", returnByValue: true })).result.value;
			return result;
		}
	}
}

let shown = 0;
const queue = Array.from({ length: games }, (_, i) => first + i);
const results = [];
const started = Date.now();
await Promise.all(
	Array.from({ length: workers }, async () => {
		const pages = await Promise.all(names.map(() => launch({ images: false, width: 800, height: 450 })));
		const states = names.map(() => ({}));
		try {
			for (let seed; (seed = queue.shift()) !== undefined; ) {
				const pair = await Promise.all(pages.map((page, i) => play(page, sites[names[i]], seed, states[i])));
				// 界面没按预期启用时，日志一致毫无意义
				pair.forEach((r, i) => {
					if (r.themed !== environments[names[i]].themed) throw new Error(`种子 ${seed}：${names[i]} 环境的十周年 UI ${r.themed ? "不该启用却启用了" : "没有启用"}，对照作废。${r.errors[0] ?? ""}`);
				});
				const [a, b] = pair.map(r => r.log);
				let at = 0;
				while (at < Math.max(a.length, b.length) && a[at] === b[at]) at++;
				const [ca, cb] = pair.map(r => r.calls ?? []);
				let fork = 0;
				while (fork < ca.length && ca[fork] === cb[fork]) fork++;
				const finished = pair.every(r => r.state === "完成");
				// 特别长的对局会超时：打到哪里就比到哪里，单独统计。卡住不算
				const partial = !finished && pair.every(r => r.state !== "卡住") && at === Math.min(a.length, b.length);
				const same = partial || (finished && at === a.length && at === b.length);
				results.push({ seed, same, partial, at, states: pair.map(r => r.state), phases: pair.map(r => r.phases), lines: [a.length, b.length], seconds: pair.map(r => r.seconds), errors: pair.map(r => r.errors.length), events: pair.map(r => r.event) });
				pair.forEach((r, i) => fs.writeFileSync(path.join(out, `${seed}-${names[i]}${i}.txt`), [...r.log, `== ${r.state} ${r.done ?? ""} ${r.event ?? ""}`, ...r.errors.map(e => `!! ${e}`)].join("\n")));
				if (!same) {
					if (++shown > Number(args.show ?? 6)) continue;
					console.log(`种子 ${seed}：第 ${at + 1} 行起不同（${names[0]} ${pair[0].state} ${a.length} 行，${names[1]} ${pair[1].state} ${b.length} 行）`);
					if (args.verbose) for (const [i, l] of [a, b].entries()) console.log(`  ${names[i]}: ${l.slice(Math.max(0, at - 1), at + 1).map(x => x.slice(0, 160)).join("\n      ")}${pair[i].event ? `\n      停在 ${pair[i].event}` : ""}\n      随机数第 ${fork}/${pair[i].calls?.length} 次：${[-1, 0].map(d => pair[i].calls?.[fork + d]).join("\n        → ")}`);
				}
			}
		} finally {
			await Promise.all(pages.map(p => p.close()));
		}
	})
);
Object.values(sites).forEach(s => s.close());
results.sort((x, y) => x.seed - y.seed);
fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(results, null, "\t"));
const count = f => results.filter(f).length;
console.log(`${names.join(" 对 ")}：${results.length} 局，日志一致 ${count(r => r.same)}（其中 ${count(r => r.partial)} 局太长没打完，已打部分一致），双方都打完 ${count(r => r.states.every(s => s === "完成"))}，有报错 ${names.map((n, i) => `${n} ${count(r => r.errors[i])}`).join("、")}，共 ${results.reduce((n, r) => n + r.phases[0], 0)} 个回合，用时 ${Math.round((Date.now() - started) / 1000)} 秒`);
process.exit(results.every(r => r.same) ? 0 : 1);
