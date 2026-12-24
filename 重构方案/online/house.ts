/**
 * 本站的规则：每个人的候选武将数（可调，最多 50）、手气卡。
 * 联机时房主建房把数量写进房间配置；手气卡由房主逐个询问，成员只负责回答。
 */
export const MOST = 50;
const LEAST = 5; // 2v2 自选队友并带替补时，一个人要挑四名
const COUNT = 30;
const LORD_COUNT = 35;
export const HAND_CHANGES = 7;

interface Engine {
	game: any;
	get: any;
}
type Lib = any;

/** 这些模式能调；有主公（地主）的，主公另有一项 */
const LORDS: Record<string, string> = { identity: "主公选将数量", doudizhu: "地主选将数量" };
const MODES = ["identity", "guozhan", "versus", "doudizhu", "single", "brawl", "boss", "chess", "tafang"];
const NAME = /^(?:connect_)?choice_(count|lord)$/;

export const clampChoices = (value: unknown, lord = false): number => {
	const number = Math.round(Number(value));
	return value === undefined || value === null || value === "" || Number.isNaN(number) ? (lord ? LORD_COUNT : COUNT) : Math.min(MOST, Math.max(LEAST, number));
};
/** 是不是“选将数量”设置，以及是不是主公那一项 */
export const choiceSetting = (name: unknown): { lord: boolean } | null => {
	const found = NAME.exec(String(name));
	return found && { lord: found[1] === "lord" };
};

/** 引擎建设置菜单之前调用：把“选将数量”加进各模式的设置 */
export function addChoiceSettings(lib: Lib): void {
	for (const mode of MODES)
		for (const [part, prefix] of [["config", ""], ["connect", "connect_"]]) {
			const items = lib.mode[mode]?.[part];
			if (!items || `${prefix}choice_count` in items) continue;
			const item = (name: string, init: number) => ({ name, init, restart: true, frequent: true, intro: `每次选将时给出多少名武将，最多 ${MOST} 名。武将不够分时会自动减少` });
			items[`${prefix}choice_count`] = item("选将数量", COUNT);
			if (LORDS[mode]) items[`${prefix}choice_lord`] = item(LORDS[mode], LORD_COUNT);
		}
	// 点将单挑可以在全部武将里随便挑，联机不提供
	delete lib.mode.single?.connect?.connect_single_mode?.item?.dianjiang;
}

/**
 * 这一局每人给多少名候选武将。各模式原来写死的数量由 engine-patches.mjs 换成它。
 * @param pool 要发给几个人、从哪个名单里发：名单不够时平分，免得后面的人没得选
 */
export function choices({ lib, game, _status }: { lib: Lib; game: any; _status: any }, lord = false, pool?: string[]): number {
	const source = _status.connectMode ? lib.configOL : (lib.config.mode_config[lib.config.mode] ?? {});
	const count = clampChoices(source[lord ? "choice_lord" : "choice_count"], lord);
	return pool ? Math.max(1, Math.min(count, Math.floor(pool.length / game.players.length))) : count;
}

/** 主公的候选：先放有主公技的，再用其他武将补足 */
export function lordChoices(lords: any[], others: any[], total: number, sort: (a: any, b: any) => number): any[] {
	const first = lords.length > total ? lords.randomGets(total).sort(sort) : lords.slice();
	return first.concat(others.filter(name => !first.includes(name)).randomGets(total - first.length));
}

/** 各模式的文件载入时调用：把上面两个函数挂到 game 上 */
export function offerChoices(engine: { lib: Lib; game: any; _status: any }): void {
	engine.game.choiceCount = (lord?: boolean, pool?: string[]) => choices(engine, lord, pool);
	engine.game.lordChoices = lordChoices;
}

/** 房间配置生成后调用（包括接手别人的房间） */
export function applyHouseRules(lib: Lib): void {
	const config = lib.configOL, saved = lib.config?.mode_config?.[config.mode] ?? {};
	config.choice_count = clampChoices(config.choice_count ?? saved.connect_choice_count);
	config.choice_lord = clampChoices(config.choice_lord ?? saved.connect_choice_lord, true);
	// 换成下面的手气卡，引擎原来的“只能换一次”不再出现
	if ("change_card" in config) config.change_card = false;
	if (config.mode === "single" && config.single_mode === "dianjiang") config.single_mode = "normal";
}

/** 联机发完起始手牌后调用：每位真人都可以换，互不等待 */
export async function luckyDraw(event: any, { game, get }: Engine): Promise<void> {
	const ask = (player: any, left: number) =>
		new Promise<boolean>(resolve => {
			const text = `是否使用手气卡更换全部手牌？还可以换 ${left} 次`;
			if (player.isOnline()) {
				player.wait((result: any) => resolve(!!result?.bool));
				// 这个函数会变成文字发到对方那里执行，里面只能用引擎的全局名字
				player.send((text: string) => {
					game.me.chooseBool({ prompt: text, ai: () => false });
					game.resume();
				}, text);
			} else if (player === game.me) {
				const next = player.chooseBool({ prompt: text, ai: () => false });
				player.wait((result: any) => resolve(!!result?.bool));
				next.forResult().then(
					(result: any) => player.unwait(result),
					() => resolve(false)
				);
			} else resolve(false);
		});

	/** discard(false) 会把牌随机放回牌堆，所以换多少次都不会耗尽牌堆 */
	const change = (player: any) => {
		const old: any[] = player.getCards("h"), pile = event.otherPile?.[player.playerid];
		game.broadcastAll(
			(player: any, cards: any[], discard: any) => {
				game.addVideo("lose", player, [get.cardsInfo(cards), [], [], []]);
				for (const card of cards) {
					card.removeGaintag(true);
					discard ? discard(card) : card.discard(false);
				}
			},
			player,
			old,
			pile?.discard
		);
		const cards: any[] = pile?.getCards ? pile.getCards(old.length) : player.getTopCards ? player.getTopCards(old.length) : get.cards(old.length);
		const tag = event.gaintag?.[player.playerid];
		if (tag) {
			game.broadcastAll(
				(player: any, list: any[]) => {
					for (let i = list.length - 1; i >= 0; i--) player.directgain(list[i][0], null, list[i][1]);
				},
				player,
				typeof tag === "function" ? tag(old.length, cards) : [[cards, tag]]
			);
		} else player.directgain(cards);
		player._start_cards = player.getCards("h");
		game.updateRoundNumber();
	};

	const targets: any[] = event.targets ?? game.players;
	await Promise.allSettled(
		targets.map(async player => {
			for (let left = HAND_CHANGES; left > 0; left--) {
				if (!player.countCards("h") || !(await ask(player, left))) return;
				change(player);
			}
		})
	);
}
