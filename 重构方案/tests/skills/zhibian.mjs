// 【直辩】（台湾包 twzhibian）拼点赢了以后的各种局面：不能报错，也不能让牌局停住。
// 用法：node tests/skills/zhibian.mjs [--code 游戏代码目录]
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map(s => s.trim().split(/\s+/)));
const media = process.env.GAME_DIR ?? "D:/claude/noname", code = args.code ?? path.resolve(import.meta.dirname, "../../../noname");

/** 自己：体力、上限、手牌；对方：手牌、装备、判定。pick：模拟真人点某个选项；不写就由电脑选。want：应当选中的选项 */
const CASES = {
	"受伤，对方有手牌，自己有非基本牌": { hp: 2, max: 4, own: ["sha", "guohe"], h: ["sha", "shan", "tao"], want: "背水！", gain: 1, recover: 1 },
	"受伤，对方有手牌，自己只有基本牌": { hp: 3, max: 4, own: ["sha"], h: ["sha", "shan"], want: "选项一", gain: 1, recover: 0 },
	"受伤，对方没有牌，自己有非基本牌": { hp: 2, max: 4, own: ["sha", "guohe"], want: "选项二", gain: 0, recover: 1 },
	"受伤但体力多，对方没有牌": { hp: 3, max: 5, own: ["guohe"], want: "选项二", gain: 0, recover: 1 },
	"没受伤，对方有一张手牌": { hp: 4, max: 4, own: ["guohe"], h: ["sha"], want: "选项一", gain: 1, recover: 0 },
	"没受伤，对方只有一件装备": { hp: 4, max: 4, own: ["sha"], e: ["zhuge"], want: "选项一", gain: 1, recover: 0 },
	"没受伤，对方只有一张判定牌": { hp: 4, max: 4, own: ["sha"], j: ["lebu"], want: "选项一", gain: 1, recover: 0 },
	"真人选背水，对方没有牌": { hp: 2, max: 4, own: ["sha", "guohe"], pick: "背水！", gain: 0, recover: 1 },
	"真人选背水，对方有装备": { hp: 2, max: 4, own: ["sha", "guohe"], e: ["zhuge"], pick: "背水！", gain: 1, recover: 1 },
	"真人选取消": { hp: 2, max: 4, own: ["sha"], h: ["sha"], pick: "cancel2", gain: 0, recover: 0 },
};

const site = await createSite({ code, media }), page = await launch({ images: false });
let bad = 0;
try {
	await prepare(page, site.url, { mode: "identity", modeConfig: { identity: { player_number: "5" } } });
	for (const [name, scene] of Object.entries(CASES)) {
		page.errors.length = 0;
		await page.goto(`${site.url}/?play=1`);
		await page.until("_status.imchoosing", "开局", 40_000);
		await page.run(`
			const scene = ${JSON.stringify(scene)};
			lib.skill.zhibian_probe = {
				trigger: { global: "phaseUseBegin" }, forced: true, popup: false, charlotte: true, filter: () => !window.__probe,
				async content(event, trigger) {
					window.__probe = { state: "开始" };
					const player = game.players.find(p => p !== game.me), target = game.players.find(p => p !== game.me && p !== player);
					for (const p of [player, target]) await p.lose(p.getCards("hej"), ui.discardPile);
					// 去掉其他技能，免得它们插进来改变结果
					for (const p of [player, target]) { p.clearSkills?.(); p.hp = 4; p.maxHp = 4; }
					player.hp = scene.hp; player.maxHp = scene.max;
					player.directgain(scene.own.map(n => game.createCard(n)));
					if (scene.h) target.directgain(scene.h.map(n => game.createCard(n)));
					for (const n of scene.e ?? []) await target.equip(game.createCard(n));
					for (const n of scene.j ?? []) await target.addJudge(game.createCard(n));
					const count = () => target.getCards("hej").length, before = { count: count(), hp: player.hp };
					player.chooseToCompare = () => ({ forResult: async () => ({ bool: true }) });
					const { chooseControl } = player;
					player.chooseControl = function (...a) {
						const next = chooseControl.apply(this, a);
						if (scene.pick) { delete next.ai; next.choice = next.controls.indexOf(scene.pick); }
						next.then(() => (window.__probe.control = next.result?.control));
						return next;
					};
					const next = game.createEvent("twzhibian", false);
					next.player = player; next.targets = [target];
					next.setContent(lib.skill.twzhibian.content);
					window.__probe.state = "执行中";
					await next;
					Object.assign(window.__probe, { state: "完成", gain: before.count - count(), recover: player.hp - before.hp });
				},
			};
			game.addGlobalSkill("zhibian_probe");
			_status.auto = true; ui.click.auto(); ui.click.auto(); _status.auto = true;
		`);
		await page.until("window.__probe?.state === '完成'", name, 25_000).catch(() => {});
		const probe = JSON.parse(await page.run("return JSON.stringify(window.__probe ?? { state: '没有触发' })"));
		// 做完之后牌局还要能继续
		const phase = await page.run("return game.phaseNumber"), continues = await page.until(`game.phaseNumber > ${phase} || _status.over`, "继续", 20_000).then(() => true, () => false);
		const errors = [...new Set(page.errors.filter(e => !/play\(\)|骨骼没有加载|特效未加载|播放组件不足|Failed to load/.test(e)).map(e => e.split("\n").slice(0, 2).join(" ").replace(/http:\/\/[^/]+/g, "")))];
		const ok = probe.state === "完成" && continues && !errors.length && (!scene.want || probe.control === scene.want) && probe.gain === scene.gain && probe.recover === scene.recover;
		if (!ok) bad++;
		console.log(`${ok ? "✔" : "✖"} ${name}：选了 ${probe.control ?? "（没选出来）"}${ok ? "" : `，状态 ${probe.state}，拿牌 ${probe.gain ?? "-"}（应 ${scene.gain}），回复 ${probe.recover ?? "-"}（应 ${scene.recover}），牌局继续 ${continues}`}`);
		errors.slice(0, 2).forEach(e => console.log("     ", e.slice(0, 220)));
	}
} finally {
	await page.close();
	site.close();
}
process.exit(bad ? 1 : 0);
