// 核对适配层登记：运行时实际发生的改动，必须全部登记并归类；规则类改动必须有理由。六套皮肤各查一遍。
import path from "node:path";
import { launch, prepare } from "../lib/browser.mjs";
import { createSite } from "../lib/site.mjs";
import { scan } from "./scan.mjs";

const code = path.resolve(import.meta.dirname, "../../../noname");
const media = process.env.GAME_DIR ?? "D:/claude/noname";
const styles = ["on", "off", "othersOff", "onlineUI", "babysha", "codename"];

/** 界面用的隐藏触发技必须写 popup: false 或 direct: true，否则引擎会记成“发动了一次技能”，数发动次数的武将技能（如蔽锋）就会出错 */
const noisy = `
	const list = window.decadeUI?.bridge?.list("view") ?? [];
	return JSON.stringify(list.map(e => e.path.match(/^lib\\.skill\\.(.+)$/)?.[1]).filter(name => {
		const info = lib.skill[name];
		return info?.trigger && lib.skill.global.includes(name) && info.popup !== false && !info.direct;
	}));`;

async function inspect(extensions, style) {
	const site = await createSite({ code, media, extensions });
	const page = await launch({ images: false });
	try {
		await prepare(page, site.url, { mode: "identity", config: style ? { extension_十周年UI_newDecadeStyle: style } : {} });
		await page.goto(`${site.url}/?play=1`);
		await page.until("_status.imchoosing", "开局", 30_000);
		// 引擎建菜单时会补上一批函数，时机和开局无关；两边都等它建好再比较
		await page.until("ui.click.configMenu && ui.click.extensionTab && ui.create.videoNode && game.editExtension && ui.updateCardPackMenu", "菜单建好", 30_000);
		return { members: JSON.parse(await page.run(scan)), registry: JSON.parse(await page.run("return JSON.stringify(window.decadeUI?.bridge?.list() ?? null)")), errors: page.errors.filter(e => /十周年UI\]/.test(e)), logged: JSON.parse(await page.run(noisy)) };
	} finally {
		await page.close();
		site.close();
	}
}

const [base, ...themed] = await Promise.all([inspect([]), ...styles.map(style => inspect(["十周年UI"], style))]);
let bad = 0;
themed.forEach(({ members, registry, errors, logged }, i) => {
	if (!registry) return (bad++, console.log(`✖ ${styles[i]}：十周年 UI 没有加载`));
	const known = new Set(registry.map(e => e.path));
	// 扩展点是往引擎的钩子数组里追加；全局技能列表由引擎的 addGlobalSkill 维护。都不经过登记
	const changed = Object.keys(members).filter(key => base.members[key] !== members[key] && !key.startsWith("lib.hooks.") && key !== "lib.onover" && !/^lib\.skill\.global(map)?$/.test(key));
	const missing = changed.filter(key => !known.has(key));
	const unclassified = registry.filter(e => e.kind === "未归类").map(e => e.path);
	const rules = registry.filter(e => e.kind === "rules");
	const unexplained = rules.filter(e => !e.reason);
	const ok = !missing.length && !unclassified.length && !unexplained.length && !errors.length && !logged.length;
	if (!ok) bad++;
	console.log(`${ok ? "✔" : "✖"} ${styles[i]}：改动 ${changed.length} 处，登记 ${registry.length} 处，规则类 ${rules.length} 处（均有理由：${!unexplained.length}）${missing.length ? `\n   未登记：${missing.join(" ")}` : ""}${unclassified.length ? `\n   未归类：${unclassified.join(" ")}` : ""}${logged.length ? `\n   会被记成发动技能：${logged.join(" ")}` : ""}${errors.length ? `\n   报错：${[...new Set(errors)].join("\n").slice(0, 600)}` : ""}`);
});
process.exit(bad ? 1 : 0);
