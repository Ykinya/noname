/**
 * @fileoverview 结算与动画的分界。
 * 这里不包含任何规则：每一步都调用引擎自己的函数，只替换其中的画面。引擎以后修改结算，会自动生效。
 */
import { lib, game, ui, get, _status } from "noname";

const dui = () => window.decadeUI;

/**
 * 执行 run 时，引擎若用 game.broadcastAll 播放画面，先交给 pick 决定是否换成十周年 UI 的画面。
 * @param {(fn: Function|string, args: any[]) => any[]|null} pick 返回新的 [函数, ...参数]，或 null 表示不换
 * @param {() => any} run
 */
function swapScenes(pick, run) {
	const { broadcastAll } = game;
	const swapped = function (fn, ...args) {
		return broadcastAll.apply(game, pick(fn, args) ?? [fn, ...args]);
	};
	const own = Object.hasOwn?.(game, "broadcastAll") ?? Object.prototype.hasOwnProperty.call(game, "broadcastAll");
	game.broadcastAll = swapped;
	const restore = () => {
		if (game.broadcastAll !== swapped) return; // 期间被别人又包了一层，交给对方恢复
		if (own) game.broadcastAll = broadcastAll;
		else delete game.broadcastAll;
	};
	return { result: run(), restore };
}

// ───────────── 获得牌 ─────────────

/**
 * 引擎的最后一步负责把牌放进手牌区、记录、联机广播，并在此之前播放动画。
 * 十周年 UI 需要相反的次序：先入手，再从来源处飞进来。所以让引擎“不带动画”地完成入手，然后自己播放。
 * @param {Function[]} steps 引擎的 gain 步骤
 */
export function gainWithScene(steps) {
	const settle = steps[steps.length - 1];
	return [
		...steps.slice(0, -1),
		async function (event, trigger, player, ...rest) {
			const { animate, cards } = event;
			// 技能自带动画函数：时机由技能决定，完全交给引擎
			if (typeof animate === "function") {
				await settle.call(this, event, trigger, player, ...rest);
				arrangeNewCards(event, player);
				return;
			}
			event.animate = null;
			try {
				await settle.call(this, event, trigger, player, ...rest);
			} finally {
				event.animate = animate;
			}
			arrangeNewCards(event, player);
			playGain(event, player, cards);
		},
	];
}

/** 引擎把新牌放在手牌最前，十周年 UI 的习惯是放在最后（特殊区的牌之前） */
function arrangeNewCards(event, player) {
	const { cards } = event;
	const hand = player.node.handcards1;
	const special = player.getCards("s").find(card => card.parentNode === hand) ?? null;
	for (const card of cards) {
		if (card.parentNode !== hand && card.parentNode !== player.node.handcards2) continue;
		card.classList.remove("drawinghidden");
		hand.insertBefore(card, special);
	}
	if (player !== game.me) return;
	cards.duiMod = event.source;
	dui().layoutHandDraws(cards);
	dui().queueNextFrameTick(dui().layoutHand, dui());
}

function playGain(event, player, cards) {
	const owner = id => (_status.connectMode ? lib.playerOL : game.playerMap)[id];
	const play = {
		draw: () => player.$draw(cards.length),
		gain: () => player.$gain(cards, event.log),
		gain2: () => player.$gain2(cards, event.log),
		draw2: () => player.$gain2(cards, event.log),
		give() {
			for (const id in event.losing_map) owner(id).$give(event.losing_map[id][0], player, event.log);
		},
		giveAuto() {
			for (const id in event.losing_map) {
				const [, hidden, shown] = event.losing_map[id];
				if (hidden.length) owner(id).$giveAuto(hidden, player, event.log);
				if (shown.length) owner(id).$give(shown, player, event.log);
			}
		},
	}[event.animate];
	if (!play) return;
	game.pause();
	setTimeout(() => {
		player.update();
		game.resume();
	}, get.delayx(400, 400) + 66);
	play();
}

// ───────────── 失去牌 ─────────────

/**
 * 引擎在牌离手之前播放弃牌动画；十周年 UI 要让牌从手里的位置飞出去，所以挪到离手之后。
 * @param {Function[]} steps 引擎的 lose 步骤
 */
export function loseWithScene([prepare, move, ...rest]) {
	return [
		async function (event, ...args) {
			const cause = event.getParent();
			const discarding = (cause.name === "discard" && event.type === "discard") || (cause.name === "loseToDiscardpile" && event.type === "loseToDiscardpile");
			const { animate } = cause;
			cause.animate = false; // 引擎据此跳过动画，其余照常
			const running = prepare.call(this, event, ...args);
			cause.animate = animate;
			await running;
			if (discarding) event.animate ??= animate;
			else if (!event.blameEvent) event.animate = false;
		},
		async function (event, trigger, player, ...args) {
			await move.call(this, event, trigger, player, ...args);
			if (event.animate !== false) playDiscard(event, player);
		},
		...rest,
	];
}

function playDiscard(event, player) {
	const { cards } = event;
	const cause = event.getParent();
	cause.discardid = lib.status.videoId++;
	game.broadcastAll(
		(player, cards, id, visible) => {
			const flying = cards.map(card => card.cards ?? [card]).flat();
			flying.duiMod = true;
			if (visible) player.$throw(flying, null, "nobroadcast");
			const nodes = flying.map(card => card.clone).filter(Boolean);
			nodes._discardtime = get.time();
			ui.todiscard[id] = nodes;
		},
		player,
		cards,
		cause.discardid,
		event.visible
	);
	const clone = cards[0]?.clone;
	if (!lib.config.sync_speed || !clone) return;
	// 与引擎相同：等第一张牌飞到位再继续
	let waiter = cause;
	if (cause.delay === false) {
		waiter = cause.getParent();
		if (!waiter.discardTransition) return;
		delete waiter.discardTransition;
	}
	const mark = (waiter.waitingForTransition = get.time());
	clone.listenTransition(() => {
		if (_status.waitingForTransition === mark && _status.paused) game.resume();
		delete waiter.waitingForTransition;
	});
}

// ───────────── 判定 ─────────────

/** 十周年 UI 不弹“某某的判定”对话框，而是把判定牌摊在桌上并标注结果 */
export function judgeWithScene([reveal, resolve, ...rest]) {
	return [
		async function (event, ...args) {
			const scene = (player, card, id, cardid) => {
				const event = game.online ? {} : _status.event;
				if (game.chess) event.node = card.copy("thrown", "center", ui.arena).addTempClass("start");
				else event.node = player.$throwordered2(card.copy(), true);
				if (lib.cardOL) lib.cardOL[cardid] = event.node;
				event.node.cardid = cardid;
				// 引擎稍后会关闭它自己的对话框；这里没有，给它一个空壳
				event.dialog = { close() {} };
				if (!window.decadeUI) {
					ui.arena.classList.add("thrownhighlight");
					event.node.classList.add("thrownhighlight");
				}
			};
			// 亮牌是引擎这一步里唯一带五个参数、第三个为文字的画面
			const { result, restore } = swapScenes(
				(fn, args) => (typeof fn === "function" && args.length === 5 && typeof args[2] === "string" ? [scene, args[0], args[1], args[3], args[4]] : null),
				() => reveal.call(this, event, ...args)
			);
			restore(); // 亮牌发生在第一个等待之前，此时已经完成
			return result;
		},
		async function (event, ...args) {
			const running = resolve.call(this, event, ...args);
			event.triggerMessage("judgeresult"); // 结果已算出，通知桌上的判定牌更新标注
			return running;
		},
		...rest,
	];
}

// ───────────── 卡牌特效 ─────────────

/**
 * 在卡牌原有效果之前播放特效，原效果原样执行
 * @param {string} effect 特效名，对应 lib.animate.skill
 * @param {(event, player, result) => boolean} [when] 满足条件才播放
 */
export function withEffect(original, effect, when) {
	return async function (event, trigger, player, result) {
		if (!when || when(event, player, result)) {
			game.broadcastAll((player, name) => void window.decadeUI?.playCardEffect?.(player, name), player, effect);
		}
		return original?.call(this, event, trigger, player, result);
	};
}

// ───────────── 蛊惑翻牌 ─────────────

/**
 * 蛊惑的声明与质疑流程用引擎版本，只把盖牌、翻牌两段画面换成十周年 UI 的。
 * 引擎的画面直接改写 transform，会丢掉牌在桌面上的位置。
 */
export function guhuoWithScene(content) {
	const cover = (card, player) => {
		const node = (_status.guhuoNode = card.copy("thrown"));
		node.classList.add("infohidden");
		node.classList.remove("decade-card");
		node.style.background = "";
		window.decadeUI.placeAtTableCenter(node, "perspective(600px) rotateY(180deg)");
		ui.arena.appendChild(node);
		ui.thrown.push(node);
		node._decadeFace = card.classList.contains("decade-card") ? card.style.background : null;
		ui.create.div(".cardsetion", get.cardsetion(player), node).style.setProperty("display", "block", "important");
	};
	const reveal = () => {
		const node = _status.guhuoNode;
		if (!node) return;
		const place = extra => window.decadeUI.placeAtTableCenter(node, extra);
		node.style.transition = "all ease-in 0.3s";
		place("perspective(600px) rotateY(270deg) translateX(52px)");
		node.listenTransition(() => {
			node.classList.remove("infohidden");
			if (node._decadeFace !== null) {
				node.classList.add("decade-card");
				node.style.background = node._decadeFace;
			}
			node.style.transition = "all 0s";
			ui.refresh(node);
			place("perspective(600px) rotateY(-90deg) translateX(52px)");
			ui.refresh(node);
			node.style.transition = "";
			ui.refresh(node);
			place("");
		});
	};
	return async function (event, trigger, player, ...rest) {
		const { result, restore } = swapScenes(
			(fn, args) => {
				if (typeof fn !== "function" || !String(fn).includes("guhuoNode")) return null;
				return args.length === 2 ? [cover, ...args] : [reveal];
			},
			() => content.call(this, event, trigger, player, ...rest)
		);
		try {
			return await result;
		} finally {
			restore();
		}
	};
}
