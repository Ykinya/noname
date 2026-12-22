/**
 * UI模块工具函数
 */
import { lib } from "noname";

/**
 * 按钮点击效果
 * @param {HTMLElement} element
 */
export function addClickEffect(element) {
	element.style.transition = "opacity 0.5s";
	const downEvent = lib.config.touchscreen ? "touchstart" : "mousedown";
	const upEvent = lib.config.touchscreen ? "touchend" : "mouseup";

	element.addEventListener(downEvent, () => {
		element.style.transform = "scale(0.95)";
	});
	element.addEventListener(upEvent, () => {
		element.style.transform = "";
	});
	element.onmouseout = () => {
		element.style.transform = "";
	};
}

/**
 * 隐藏弹窗
 * @param {Object} dialog
 * @param {string} prop
 * @param {string} value
 * @param {number} [delay=1000]
 */
export function hideDialog(dialog, prop, value, delay = 1000) {
	if (!dialog?.show) return;
	dialog.style[prop] = value;
	setTimeout(() => {
		dialog.hide();
		dialog.show = false;
	}, delay);
}

