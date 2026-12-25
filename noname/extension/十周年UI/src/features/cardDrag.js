/**
 * @fileoverview 手牌拖动：在手牌区里左右拖是换位置；拖出手牌区再松手就是使用。
 * 牌跟着指针走。松手时指着谁就对谁使用；只有一个合法目标时自动选他；要选好几张牌、好几个目标的，先选上，等玩家点确定。
 * 引擎原来的拖拽（从牌上拉一条虚线到目标）只在手牌上停用，对话框、武将上的照旧。
 */
import { lib, game, ui, get, _status } from "noname";

const THRESHOLD = 8;

/**
 * @typedef {Object} Drag
 * @property {HTMLElement} card
 * @property {number} x 按下的位置
 * @property {number} y
 * @property {number} top 手牌区上沿，超过它就算拖出去了
 * @property {"wait"|"sort"|"lift"|"none"} mode
 * @property {any} [event] 开始拖动时的事件；中途换了就作废
 * @property {boolean} [usable] 这张牌现在能不能用
 * @property {boolean} [picked] 是不是由这次拖动选中的
 * @property {boolean} [armed] 已经拖出手牌区
 */
/** @type {Drag|null} */
let drag = null;
/** @type {HTMLElement|null} */
let tip = null;
/** @type {HTMLElement|null} */
let aimed = null;

const inHand = card => !!card?.parentNode && (card.parentNode === ui.handcards1 || card.parentNode === ui.handcards2);
const zoom = () => game.documentZoom || 1;
const myTurnToPick = event => !!event?.isMine?.() && !!event.filterCard && !_status.auto && !_status.video && ui.arena.classList.contains("selecting");
/** 引擎还在等我回答这个询问。不能看 event.result：联机时别人的回答也会写在上面 */
const waiting = event => !!event && _status.event === event && !!_status.paused;
/** @returns {[number, number]} */
const range = select => get.select(select);

/** 按引擎的规矩点一下：这两个标记不清掉，它会当成重复点击忽略 */
function click(kind, node) {
	_status.clicked = _status.dragged = false;
	ui.click[kind].call(node);
	_status.clicked = false;
}

function showTip(text, x, y, bad) {
	if (!tip) {
		tip = document.createElement("span");
		tip.className = "dui-drag-tip";
		document.body.append(tip);
	}
	tip.textContent = text;
	tip.classList.toggle("bad", !!bad);
	tip.style.left = `${x / zoom()}px`;
	tip.style.top = `${y / zoom()}px`;
}

function aim(player) {
	if (aimed === player) return;
	aimed?.classList.remove("dui-drag-target");
	aimed = player;
	player?.classList.add("dui-drag-target");
}

/** 指针下面的角色 */
function playerAt(x, y) {
	const player = document.elementFromPoint(x, y)?.closest?.("#arena .player");
	return player?.playerid || player?.dataset?.position !== undefined ? player : null;
}

/** 这个角色现在能不能被选为目标（包括已经自动选上的） */
const canTarget = player => player?.classList.contains("selectable") || player?.classList.contains("selected");

// ───────────── 使用 ─────────────

function lift() {
	const { card } = drag;
	const event = (drag.event = _status.event);
	drag.mode = "lift";
	delete _status._swipeorigin; // 触屏的“上滑呼出菜单”
	if (!card.classList.contains("selected")) {
		// 只能选一张、又已经选了别的牌：换成这一张
		if (!card.classList.contains("selectable") && ui.selected.cards.length === 1 && range(event.selectCard)[1] === 1) click("card", ui.selected.cards[0]);
		if (card.classList.contains("selectable")) {
			click("card", card);
			drag.picked = card.classList.contains("selected");
		}
	}
	drag.usable = card.classList.contains("selected");
	card.classList.add("dui-dragging");
	const box = ui.handcards1Container;
	// 手牌多到要横向滚动时，容器会裁掉拖出去的牌
	if (box?.classList.contains("scrollh")) {
		drag.scroll = box.scrollLeft;
		box.classList.add("dui-drag-open");
		ui.handcards1.style.marginLeft = `${-drag.scroll}px`;
	}
}

function follow(x, y) {
	const { card } = drag;
	card.style.translate = `${(x - drag.x) / zoom()}px ${(y - drag.y) / zoom()}px`;
	drag.armed = y < drag.top;
	const event = _status.event;
	const choosing = drag.usable && !!event.filterTarget && range(event.selectTarget)[1] > 0;
	const player = drag.armed && choosing ? playerAt(x, y) : null;
	aim(canTarget(player) ? player : null);
	const text = !drag.usable ? "现在不能用这张牌" : !drag.armed ? "拖出手牌区使用" : aimed ? `对 ${aimed === game.me ? "自己" : get.translation(aimed)} 使用` : player ? "不能对他使用" : event.name === "chooseToUse" ? "松手使用" : "松手选定";
	showTip(text, x, y, !drag.usable || (player && !aimed));
}

/** 松手：能直接用就用掉，否则把牌留在选中状态，由玩家接着点目标或确定 */
function play(x, y) {
	const { event } = drag;
	const needsTarget = !!event.filterTarget && range(event.selectTarget)[1] > 0;
	const player = needsTarget ? playerAt(x, y) : null;
	if (player && !player.classList.contains("selected")) {
		if (!player.classList.contains("selectable")) return void game.check();
		click("target", player);
	}
	if (!waiting(event)) return; // 已经自动确定了
	let ok = game.check();
	const left = () => [...game.players, ...game.dead].filter(p => p.classList.contains("selectable") && !p.classList.contains("selected"));
	if (!ok && needsTarget && !player && left().length === 1 && ui.selected.targets.length + 1 >= range(event.selectTarget)[0]) {
		click("target", left()[0]);
		if (!waiting(event)) return;
		ok = game.check();
	}
	if (!ok) return;
	const [, cards] = range(event.selectCard), [, targets] = event.filterTarget ? range(event.selectTarget) : [0, -1];
	const cardsDone = cards < 0 || ui.selected.cards.length >= cards;
	const targetsDone = targets < 0 || ui.selected.targets.length >= targets || !left().length;
	if (!cardsDone || !targetsDone) return;
	ui.confirm?.close();
	ui.click.ok();
}

// ───────────── 换位置 ─────────────

const canSort = card => card.parentNode === ui.handcards1 && Number.isFinite(card.tx) && !ui.handcards1Container?.classList.contains("scrollh") && !game.me?.hasSkillTag("noSortCard");

function sort(x) {
	const { card } = drag;
	drag.from ??= card.tx;
	const at = drag.from + (x - drag.x) / zoom();
	const others = [...ui.handcards1.childNodes].filter(node => node !== card && !node.classList.contains("removing"));
	const next = others.find(node => Number.isFinite(node.tx) && node.tx > at) ?? null;
	if (next !== (card.nextSibling?.classList?.contains("removing") ? null : card.nextSibling)) {
		ui.handcards1.insertBefore(card, next);
		window.decadeUI?.layout?.updateHand?.();
	}
	card.style.translate = `${at - card.tx}px 0px`;
}

// ───────────── 指针 ─────────────

function onDown(e) {
	if (drag) finish();
	if (!lib.config.enable_drag || !e.isPrimary || e.button > 0 || _status.video) return;
	const card = e.target?.closest?.(".card");
	if (!inHand(card) || ui.handcards1Container?.parentNode !== ui.me) return;
	drag = { card, x: e.clientX, y: e.clientY, top: card.getBoundingClientRect().top - 6, mode: "wait" };
}

function onMove(e) {
	if (!drag || !e.isPrimary) return;
	const { card } = drag, { clientX: x, clientY: y } = e;
	delete card._waitingfordrag; // 引擎的触屏拖拽
	if (!inHand(card) || (drag.event && _status.event !== drag.event)) return finish();
	const dx = x - drag.x, dy = y - drag.y;
	if (drag.mode === "wait") {
		if (Math.hypot(dx, dy) < THRESHOLD) return;
		ui.click.longpresscancel?.call(card);
		ui.click.mouseentercancel?.();
		_status.dragged = _status.mousedown = true;
		if (-dy > Math.abs(dx) && myTurnToPick(_status.event)) lift();
		else drag.mode = canSort(card) ? "sort" : "none";
		if (drag.mode === "sort") card.classList.add("dui-dragging");
	}
	if (drag.mode !== "lift" && y < drag.top && myTurnToPick(_status.event)) lift();
	if (drag.mode === "sort") sort(x);
	else if (drag.mode === "lift") {
		_status.dragged = true;
		follow(x, y);
	}
}

/** @param {PointerEvent} [e] 不给就是中途取消 */
function finish(e) {
	if (!drag) return;
	const { card, mode, event, usable, picked, armed, scroll } = drag, moved = mode !== "wait";
	const same = waiting(event);
	if (moved) {
		_status.mousedown = false;
		if (e?.type === "pointerup") swallowClick();
	}
	if (mode === "lift") {
		if (e?.type === "pointerup" && armed && usable && same) {
			stayAt((e.clientX - drag.x) / zoom(), (e.clientY - drag.y) / zoom());
			play(e.clientX, e.clientY);
		}
		else if (picked && same && card.classList.contains("selected")) click("card", card);
		else if (same) game.check();
	}
	drag = null;
	aim(null);
	tip?.remove();
	tip = null;
	if (!moved) return;
	// 触屏：随后的 touchend 要靠它知道这不是点按，引擎会在那之后清掉
	_status.dragged = e?.pointerType === "touch";
	card.classList.remove("dui-dragging");
	card.style.translate = "";
	if (scroll !== undefined) {
		ui.handcards1Container?.classList.remove("dui-drag-open");
		ui.handcards1.style.marginLeft = "";
		if (ui.handcards1Container) ui.handcards1Container.scrollLeft = scroll;
	}
	// 用出去了：等它从松手的地方飞走，再把剩下的牌排好
	const used = mode === "lift" && !waiting(event);
	setTimeout(() => window.decadeUI?.layout?.updateHand?.(), used ? 400 : 0);
}

/** 把牌的位置改成松手的地方：十周年 UI 的出牌动画从 tx、ty 开始飞 */
function stayAt(dx, dy) {
	const { card } = drag;
	card.style.translate = "";
	if (!Number.isFinite(card.tx)) return;
	card.tx += dx;
	card.ty += dy;
	card._transform = card.style.transform = `translate(${card.tx}px,${card.ty}px) scale(${window.decadeUI.boundsCaches.hand.cardScale})`;
}

/** 松手后浏览器还会补一个 click，引擎会当成“点了空白处”而取消选择 */
function swallowClick() {
	const stop = e => e.stopPropagation();
	window.addEventListener("click", stop, true);
	setTimeout(() => window.removeEventListener("click", stop, true), 30);
}

/** 引擎在按下鼠标时就选中牌并开始拉虚线；手牌改由这里处理，按下时只做它原来的清理 */
function keepFromEngine(e) {
	if (e.button !== 0 || !lib.config.enable_drag || !inHand(e.target?.closest?.(".card"))) return;
	e.stopPropagation();
	for (const dialog of ui.window.querySelectorAll("#window>.dialog.popped:not(.static)")) dialog.delete();
}

/** 设置手牌拖动 */
export function setupCardDrag() {
	document.addEventListener("pointerdown", onDown, true);
	document.addEventListener("pointermove", onMove, true);
	document.addEventListener("pointerup", finish, true);
	document.addEventListener("pointercancel", () => finish(), true);
	window.addEventListener("blur", () => finish());
	// 引擎的监听在 document 上，在它之前拦下
	document.documentElement.addEventListener("mousedown", keepFromEngine);
}
