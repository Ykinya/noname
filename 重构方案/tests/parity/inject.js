// 在游戏加载前注入页面：固定随机数、加快时间、让 AI 接管所有人，并记录结算日志。
// 由 run.mjs 把 __SEED__ 和 __SPEED__ 换成实际数值。
(() => {
	const SEED = __SEED__, SPEED = __SPEED__;

	// ── 时间：等比例加快，先后顺序不变 ──
	// 开局后才加快：游戏自带“载入超时就重置设置”的保护，加载阶段加快会误触发它
	let rate = 1;
	const { setTimeout: st, setInterval: si } = window;
	window.__realTimeout = st.bind(window);
	window.setTimeout = (fn, ms, ...args) => st(fn, (Number(ms) || 0) / rate, ...args);
	window.setInterval = (fn, ms, ...args) => si(fn, Math.max(1, (Number(ms) || 0) / rate), ...args);
	// 结算对照不需要画面：绘制占了八成以上的时间，关掉后一局快约五倍
	window.requestAnimationFrame = fn => st(() => fn(performance.now()), 16 / rate);
	window.cancelAnimationFrame = clearTimeout;
	document.addEventListener("DOMContentLoaded", () => {
		const style = document.createElement("style");
		style.textContent = "body{display:none!important}";
		document.documentElement.appendChild(style);
	});

	// ── 随机数：规则代码用固定序列；界面代码另用一条，互不影响 ──
	const makeRandom = seed => () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	let rules = null;
	const view = makeRandom(SEED ^ 0x5bd1e995);
	const original = Math.random;
	Error.stackTraceLimit = 200;
	// 动画（名字以 $ 开头的方法）、音效、元素编号属于界面；其余看离得最近的调用者是不是十周年 UI。
	// 只看最近的一层：十周年 UI 包装了发牌等规则函数，那里面的随机数仍然属于规则。
	// 例外：$cardsGotoPile 等虽然以 $ 开头，却是把牌放进牌堆的规则
	const VIEW_ANYWHERE = /\.\$(?!cards)\w+ |\[as \$(?!cards)\w+\]|[pP]layAudio|SkillAudio|tryAudio|DieAudio|get\/audio\.js/;
	const RULES = /GameEvent|\/mode\/|\/character\/|\/card\//;
	const isView = stack => {
		if (VIEW_ANYWHERE.test(stack) || !RULES.test(stack)) return true;
		const nearest = stack.split("\n").slice(2).find(line => !/Array\.|polyfill|\(<anonymous>\)/.test(line)) ?? "";
		// 选将按钮随机换成同一武将的另一版本：选中后真的会用这个版本，算规则
		if (/Object\.character .*\/ui\/create\/|character-button\.js/.test(nearest)) return false;
		return /\bGet\.id /.test(nearest) || /\/extension\/%E5%8D%81%E5%91%A8%E5%B9%B4UI\/(?!src\/skills\/)/.test(nearest);
	};
	// 记下每次规则随机数的调用者，两边出现分叉时据此定位原因
	const calls = [];
	Math.random = () => {
		if (!rules) return original();
		const { stack } = new Error();
		if (isView(stack)) return view();
		if (calls.length < 200_000) calls.push(stack.split("\n").slice(2).filter(line => !/%E5%8D%81%E5%91%A8%E5%B9%B4UI|Object\.character /.test(line)).slice(0, 4).map(line => line.trim().replace(/^at (async )?/, "").replace(/ ?\(?http.*/, "")).join(" ← "));
		return rules();
	};

	// ── 记录 ──
	const record = (window.__parity = { log: [], done: null, errors: [], phases: 0, calls });
	// 临时技能的名字带随机后缀
	const strip = s => String(s).replace(/<\/?[a-z][^>]*>/g, "").replace(/player_when_\w+/g, "player_when").replace(/新杀|手杀|OL|TW|新/g, ""); // 十周年 UI 不显示这些武将名前缀
	window.addEventListener("error", e => record.errors.push(String(e.error?.stack ?? e.message).slice(0, 400)));
	window.addEventListener("unhandledrejection", e => record.errors.push(String(e.reason?.stack ?? e.reason).slice(0, 400)));

	const install = async () => {
		const { lib, game, get, ui, ai, _status } = await import("/noname.js");
		window.__engine = { lib, game, get, ui, ai, _status };
		Object.defineProperty(record, "themed", { enumerable: true, get: () => !!window.decadeUI?.layout && !!document.querySelector(".hand-wrap") });
		const cardText = c => `${get.suit(c, false)}${get.number(c, false)}${c.name}${c.nature ? `.${c.nature}` : ""}`;
		// 快照里连牌上的标记一起记：有些技能靠标记判断
		const areaText = (p, area) => p.getCards(area).map(c => cardText(c) + (c.gaintag?.length ? `<${[...c.gaintag].sort().join("+")}>` : "")).sort().join(",");
		const snapshot = () =>
			game.players
				.concat(game.dead)
				.sort((a, b) => a.getSeatNum() - b.getSeatNum())
				.map(p => [p.getSeatNum(), p.name1, p.identity, p.isDead() ? "死" : `${p.hp}/${p.maxHp}+${p.hujia}`, `手${areaText(p, "h")}`, `装${areaText(p, "e")}`, `判${areaText(p, "j")}`, `特${areaText(p, "sx")}`, p.isLinked() ? "横" : "", p.isTurnedOver() ? "翻" : "", p.getSkills(null, false, false).map(strip).filter(s => !/decadeUI|^mx_|^_/.test(s)).sort().join(",")].join("|"));
		const createEvent = game.createEvent;
		game.createEvent = function (name, ...rest) {
			if (name === "game" && !rules) {
				// 模式和扩展都已加载完，从这里开始两边的随机序列才对齐
				rules = makeRandom(SEED);
				rate = SPEED;
				_status.auto = true;
				// 牌堆里有花色点数完全相同的牌（如两张红桃10杀），建牌堆时给每张编号，排序时才不会认错
				const { cards: buildPile } = ui.create;
				let serial = 0;
				ui.create.cards = function (...args) {
					const result = buildPile.apply(this, args);
					for (const card of ui.cardPile.childNodes) card.__order ??= serial++;
					return result;
				};
				// 新获得的手牌，引擎放在最前，十周年 UI 放在最后。这只是排列不同，但 AI 遇到同分的牌会取靠前的一张，
				// 所以先统一成固定顺序，否则之后的对局会完全不同，看不出真正的结算差异。
				const proto = lib.element.Player.prototype;
				const { iterableGetCards } = proto;
				const order = (a, b) => (a.suit + a.name).localeCompare(b.suit + b.name) || a.number - b.number || String(a.nature).localeCompare(String(b.nature)) || (a.__order ?? 0) - (b.__order ?? 0) || String(a.gaintag).localeCompare(String(b.gaintag));
				// 筛选函数也要按固定顺序调用：引擎评估 AI 时会缓存嵌套计数的结果（CacheContext），只认第一次调用，
				// 于是火攻等牌的评分取决于哪张牌排在最前
				proto.iterableGetCards = function* (position, filter) {
					const own = typeof filter === "function";
					const cards = [...iterableGetCards.call(this, position, own ? undefined : filter)];
					const inHand = card => card.parentNode === this.node.handcards1 || card.parentNode === this.node.handcards2;
					const hand = cards.filter(inHand).sort(order);
					for (const card of cards) {
						const next = inHand(card) ? hand.shift() : card;
						if (!own || filter(next)) yield next;
					}
				};
				/* __PROBE__ */
				const { log, over } = game;
				game.log = function (...args) {
					const line = args.map(a => (get.itemtype(a) === "card" ? cardText(a) : get.itemtype(a) === "cards" ? a.map(cardText).join(",") : typeof a === "string" ? get.translation(a.replace(/^#[rygb]/, "")) : get.translation(a))).map(strip).join("");
					// 引擎在获得牌已全部转移时，仍会打一行没有内容的“获得了”；十周年 UI 不打
					if (line && !line.endsWith("获得了")) record.log.push(line);
					if (line.endsWith("回合开始")) {
						record.phases++;
						record.log.push(...snapshot());
					}
					return log.apply(this, args);
				};
				game.over = function (...args) {
					if (!_status.over) {
						record.log.push(...snapshot());
						record.done = strip(args[0]);
					}
					return over.apply(this, args);
				};
			}
			return createEvent.call(this, name, ...rest);
		};
	};
	document.addEventListener("DOMContentLoaded", () => {
		if (new URLSearchParams(location.search).get("play") === "1") install().catch(e => record.errors.push(`注入失败：${e.stack}`));
	});
})();
