/**
 * @fileoverview 武将详情（配图、技能文字）按屏幕大小整体放大并居中。
 * 六套皮肤的详情窗口都是按 1280 宽的屏幕写死尺寸的，大屏幕上字很小，手机上又会超出屏幕。
 */

/** 最多放大到几倍，再大字就太粗了 */
const MOST = 1.8;

/** 窗口连同伸到外面的立绘一共占多大（未放大时，以窗口左上角为原点） */
function bounds(dialog, double) {
	const style = getComputedStyle(dialog, "::before");
	const boxes = [[0, 0, dialog.offsetWidth, dialog.offsetHeight]];
	// 背景图画在 ::before 上，比窗口本身大一圈
	if (style.content !== "none") boxes.push([parseFloat(style.left) || 0, parseFloat(style.top) || 0, parseFloat(style.width) || 0, parseFloat(style.height) || 0]);
	for (const node of dialog.children) if (node.classList.contains("skin1") || (double && node.classList.contains("skin2"))) boxes.push([node.offsetLeft, node.offsetTop, node.offsetWidth, node.offsetHeight]);
	const left = Math.min(...boxes.map(b => b[0])), top = Math.min(...boxes.map(b => b[1]));
	return { left, top, width: Math.max(...boxes.map(b => b[0] + b[2])) - left, height: Math.max(...boxes.map(b => b[1] + b[3])) - top };
}

/**
 * @param {HTMLElement} container 铺满屏幕的外层，详情窗口在它里面
 * @param {boolean} double 双将，两张立绘
 */
function enlarge(container, double) {
	const dialog = container.querySelector(':scope > [class*="-character-dialog"]');
	if (!dialog) return;
	const { clientWidth: width, clientHeight: height } = container;
	if (!width || !height) return;
	Object.assign(dialog.style, { zoom: "", left: "", top: "" });
	const part = Math.min(width, height) < 520 ? 0.96 : 0.86;
	// 新杀的窗口本来就按屏幕比例定大小，只需要放大里面的字
	if (dialog.classList.contains("xinsha-character-dialog")) return void (dialog.style.zoom = String(Math.min(MOST, Math.max(1, Math.min(width / 950, height / 530)))));
	const box = bounds(dialog, double);
	const scale = Math.min(MOST, (width * part) / box.width, (height * part) / box.height);
	// 放大后 left、top 也会乘上倍数，所以先除掉
	dialog.style.zoom = String(scale);
	dialog.style.left = `${width / 2 / scale - box.left - box.width / 2}px`;
	dialog.style.top = `${height / 2 / scale - box.top - box.height / 2}px`;
}

/** 让皮肤插件打开的详情窗口自动放大 */
export function enlargeDetails(plugin) {
	const create = plugin?._createDialogContainer;
	if (!create) return plugin;
	plugin._createDialogContainer = function (...args) {
		const container = create.apply(this, args);
		const { show } = container;
		let double = false;
		const fit = () => (container.isConnected ? enlarge(container, double) : window.removeEventListener("resize", fit));
		container.show = function (player, ...inner) {
			const result = show.call(this, player, ...inner);
			double = !!player?.name2;
			fit();
			window.addEventListener("resize", fit);
			return result;
		};
		return container;
	};
	return plugin;
}
