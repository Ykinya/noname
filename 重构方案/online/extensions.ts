/**
 * 扩展加载检查与房间规则校验（浏览器端）。
 *
 * 1. 加载检查：info.json 写明的最低版本不满足时跳过该扩展并说明原因，不让它在加载途中报错。
 * 2. 规则校验：把“会影响联机牌局的内容”汇总成 rulesHash，随房间配置公布。成员进房间前比较，
 *    不一致时列出具体差异，由成员决定是否仍然加入。只有外观的扩展不计入。
 */

/** asset 皮肤语音；content 武将卡牌；ui 界面；engine 改结算 */
export type Level = "asset" | "content" | "ui" | "engine";

/** info.json 里与兼容有关的字段，全部可省略 */
export interface ExtensionInfo {
	name?: string;
	version?: string;
	minNonameVersion?: string;
	maxTestedVersion?: string;
	level?: Level;
	affectsRules?: boolean;
}
export interface RuleItem {
	name: string;
	version: string;
	/** 代码内容的哈希；不是从本服务器加载的扩展为空 */
	hash: string;
}
export interface Rules {
	hash: string;
	version: string;
	engine: string;
	extensions: RuleItem[];
}

/** 逐段比较版本号，缺少的段算 0："1.11.6" < "1.11.6.1" < "1.12" */
export function compareVersions(a: string, b: string): number {
	const [x, y] = [a, b].map(v => (String(v).match(/\d+/g) ?? []).map(Number));
	for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
	return 0;
}

/** 是否可以加载。block：不能加载的原因；warn：可以加载，但作者没有在这个版本上测试过 */
export function checkExtension(name: string, info: ExtensionInfo, gameVersion: string): { block?: string; warn?: string } {
	if (info.minNonameVersion && compareVersions(gameVersion, info.minNonameVersion) < 0) return { block: `扩展《${name}》需要无名杀 ${info.minNonameVersion} 或更高版本，当前是 ${gameVersion}，本次已跳过` };
	if (info.maxTestedVersion && compareVersions(gameVersion, info.maxTestedVersion) > 0) return { warn: `扩展《${name}》只在无名杀 ${info.maxTestedVersion} 及以下测试过，当前是 ${gameVersion}` };
	return {};
}

/** 作者没有声明时，按扩展实际带的内容推断：有武将、卡牌或技能就算 content */
export function inferLevel(info: ExtensionInfo, pack: any): Level {
	if (info.level) return info.level;
	const has = (part: any) => !!part && typeof part === "object" && Object.keys(part).length > 0;
	return has(pack?.character?.character) || has(pack?.card?.card) || has(pack?.skill?.skill) ? "content" : "ui";
}
export const affectsRules = (info: ExtensionInfo, level: Level): boolean => info.affectsRules ?? (level === "content" || level === "engine");

/** SHA-256。局域网用 http 打开时浏览器不提供 crypto.subtle，所以自带一份 */
export function sha256(text: string): string {
	const K: number[] = [], H: number[] = [];
	for (let n = 2; K.length < 64; n++) {
		if (K.some((_, i) => PRIMES[i] && n % PRIMES[i] === 0)) continue;
		PRIMES[K.length] = n;
		if (H.length < 8) H.push(fraction(Math.sqrt(n)));
		K.push(fraction(Math.cbrt(n)));
	}
	const bytes = new TextEncoder().encode(text);
	const length = ((bytes.length + 72) >> 6) << 6;
	const view = new DataView(new ArrayBuffer(length));
	bytes.forEach((b, i) => view.setUint8(i, b));
	view.setUint8(bytes.length, 0x80);
	view.setUint32(length - 8, Math.floor(bytes.length / 0x20000000));
	view.setUint32(length - 4, bytes.length << 3);
	const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n));
	const w = new Int32Array(64);
	for (let at = 0; at < length; at += 64) {
		for (let i = 0; i < 16; i++) w[i] = view.getInt32(at + i * 4);
		for (let i = 16; i < 64; i++) w[i] = (w[i - 16] + (rotate(w[i - 15], 7) ^ rotate(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 7] + (rotate(w[i - 2], 17) ^ rotate(w[i - 2], 19) ^ (w[i - 2] >>> 10))) | 0;
		let [a, b, c, d, e, f, g, h] = H;
		for (let i = 0; i < 64; i++) {
			const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
			const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
			[h, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
		}
		[a, b, c, d, e, f, g, h].forEach((v, i) => (H[i] = (H[i] + v) | 0));
	}
	return H.map(v => (v >>> 0).toString(16).padStart(8, "0")).join("");
}
const PRIMES: number[] = [];
const fraction = (x: number) => ((x - Math.floor(x)) * 0x100000000) | 0;

export function buildRules(version: string, engine: string, items: RuleItem[]): Rules {
	const extensions = [...items].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	return { version, engine, extensions, hash: sha256(JSON.stringify([version, engine, extensions.map(e => [e.name, e.version, e.hash])])) };
}

/** 逐条说明差异；空数组表示一致。对方没有公布（旧版本）时无从比较，也返回空数组 */
export function describeDifferences(host: Rules | null | undefined, mine: Rules | null | undefined): string[] {
	if (!host?.hash || !mine?.hash || host.hash === mine.hash) return [];
	const lines: string[] = [];
	if (host.version !== mine.version) lines.push(`游戏版本不同：房主 ${host.version}，你 ${mine.version}`);
	else if (host.engine && mine.engine && host.engine !== mine.engine) lines.push("游戏文件不是同一份：双方都刷新页面（Ctrl+F5）后通常会一致");
	const theirs = new Map((host.extensions ?? []).map(e => [e.name, e])), own = new Map(mine.extensions.map(e => [e.name, e]));
	for (const [name, e] of theirs) {
		const m = own.get(name);
		if (!m) lines.push(`你没有启用扩展《${name}》（房主 ${e.version}）`);
		else if (m.version !== e.version) lines.push(`扩展《${name}》版本不同：房主 ${e.version}，你 ${m.version}`);
		else if (m.hash && e.hash && m.hash !== e.hash) lines.push(`扩展《${name}》版本号相同，但内容不同`);
	}
	for (const [name, e] of own) if (!theirs.has(name)) lines.push(`你多启用了扩展《${name}》（${e.version}），房主没有`);
	return lines;
}

// ── 以下由引擎补丁调用 ──

interface ServerData {
	engine: string;
	extensions: Record<string, { hash: string; info: ExtensionInfo }>;
}
let server: ServerData | null = null;
/** 本服务器上各扩展的 info.json 和内容哈希。取不到（例如文件服务是旧版）就跳过全部检查，不影响游戏 */
const ready: Promise<void> =
	typeof fetch === "function" && typeof location !== "undefined"
		? fetch("/online/extensions.json", { cache: "no-cache" })
				.then(r => (r.ok ? r.json() : null))
				.then(data => void (server = data?.extensions ? data : null))
				.catch(() => {})
		: Promise.resolve();

/** 进入了游戏就清掉起始页留下的标记；一直没清掉，下次打开起始页会提供安全模式 */
if (typeof document !== "undefined" && typeof localStorage !== "undefined") {
	const timer = setInterval(() => {
		if (!document.querySelector("#arena, #splash")) return;
		localStorage.removeItem("noname_boot_pending");
		clearInterval(timer);
	}, 1000);
}

/** 加载前检查。返回 true 表示应当跳过 */
export async function shouldSkip(name: string, gameVersion: string): Promise<boolean> {
	await ready;
	const info = server?.extensions[name]?.info;
	if (!info) return false;
	const { block, warn } = checkExtension(name, info, gameVersion);
	if (warn) console.warn(`[扩展检查] ${warn}`);
	if (!block) return false;
	console.error(`[扩展检查] ${block}`);
	// 同样的提醒只弹一次，不在每次打开时打扰
	const seen = `noname_extension_skipped:${name}`;
	if (localStorage.getItem(seen) !== block) {
		localStorage.setItem(seen, block);
		alert(block);
	}
	return true;
}

/**
 * 本机的规则清单，由两部分组成：
 * - 声明了会影响规则的扩展，以及自称支持联机（connect）且带有武将、卡牌或技能的扩展。其余扩展联机时引擎不会运行；
 * - 扩展带来的、可用于联机的武将包和卡牌包。引擎自带的包已经由版本和 engine 哈希覆盖。
 */
export function currentRules(lib: any): Rules | null {
	if (!server) return null;
	const items: RuleItem[] = [];
	const running = new Map<string, any[]>((lib.extensions ?? []).map((e: any[]) => [e[0], e]));
	for (const name of lib.config.extensions ?? []) {
		if (!lib.config[`extension_${name}_enable`]) continue;
		const { info = {}, hash = "" } = server.extensions[name] ?? {};
		const declared = info.level !== undefined || info.affectsRules !== undefined, pack = running.get(name)?.[4];
		if ((declared || running.get(name)?.[5]) && affectsRules(info, inferLevel(info, pack))) items.push({ name, version: String(info.version ?? pack?.version ?? "未知"), hash });
	}
	const packs = (kind: string, names: string[], stock: string[], contents: any) => {
		for (const name of names ?? []) {
			if (stock?.includes(name) || name.startsWith("mode_")) continue;
			const members = Object.keys(contents?.[name] ?? {}).sort();
			const title = String(lib.translate?.[`${name}_${kind}_config`] ?? name).replace(/<[^>]*>/g, "");
			items.push({ name: title, version: `${members.length} ${kind === "character" ? "名武将" : "种卡牌"}`, hash: sha256(members.join()).slice(0, 16) });
		}
	};
	packs("character", lib.connectCharacterPack, lib.config.all?.characters, lib.characterPack);
	packs("card", lib.connectCardPack, lib.config.all?.cards, lib.cardPack);
	return buildRules(String(lib.version), server.engine, items);
}

/** 点击房间时调用：一致直接进；不一致列出差异，让玩家决定 */
export function confirmRoom(lib: any, config: any): boolean {
	const lines = describeDifferences(config?.rules, currentRules(lib));
	return !lines.length || confirm(`你和房主的游戏内容不一致：\n\n${lines.map(l => "· " + l).join("\n")}\n\n仍然加入可能出现技能缺失或局面不同步。要继续吗？`);
}
