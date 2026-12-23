/** 在页面里执行：列出引擎对象上所有函数成员的源码，用来比较哪些被改动过 */
export const scan = `
	const roots = {
		game, get, ui, "ui.create": ui.create, "ui.click": ui.click, "ui.update": ui.update,
		"lib.init": lib.init, "lib.element.player": lib.element.Player.prototype, "lib.element.card": lib.element.Card.prototype,
		"lib.element.content": lib.element.content, "lib.element.dialog": lib.element.Dialog.prototype, "lib.element.control": lib.element.Control.prototype,
		"lib.element.event": lib.element.GameEvent.prototype, "lib.element.button": lib.element.Button.prototype, "lib.hooks": lib.hooks, "lib.skill": lib.skill, "lib.card": lib.card, lib,
	};
	const text = v => (typeof v === "function" ? Function.prototype.toString.call(v) : Array.isArray(v) ? v.map(text).join("\\n--\\n") : v && typeof v === "object" && !(v instanceof Node) ? Object.keys(v).filter(k => typeof v[k] === "function" || Array.isArray(v[k])).map(k => k + "=" + text(v[k])).join("\\n;;\\n") : typeof v);
	const result = {};
	for (const [name, object] of Object.entries(roots)) {
		if (!object) continue;
		const names = new Set();
		for (let o = object; o && o !== Object.prototype && o !== HTMLDivElement.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o)) Object.getOwnPropertyNames(o).forEach(n => names.add(n));
		for (const n of names) {
			let v;
			try { v = object[n]; } catch { continue; }
			const own = Object.getOwnPropertyDescriptor(object, n);
			if (own?.get) result[name + "." + n] = "getter:" + own.get;
			else if (name === "lib.card" && n === "list") result[name + "." + n] = v.map(text).sort().join("\\n--\\n"); // 牌表开局时会洗乱，只比较内容
			else if (typeof v === "function" || (Array.isArray(v) && v.some(x => typeof x === "function")) || name === "lib.skill" || name === "lib.card") result[name + "." + n] = text(v);
		}
	}
	return JSON.stringify(result);
`;
