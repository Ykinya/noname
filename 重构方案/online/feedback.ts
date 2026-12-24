/** 问题反馈：文字和图片，存到服务器，管理员在后台看。没有启用账号的网站上不出现 */
import { ACCOUNT_FLAG } from "./account-keys.ts";

export const MAX_TEXT = 10_000;
export const MAX_IMAGES = 9;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export const feedbackEnabled = (): boolean => !!localStorage.getItem(ACCOUNT_FLAG);

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) => {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
};

/** 最近的页面报错，一起交上来便于查原因 */
const errors: string[] = [];
let watching = false;
export function watchErrors(): void {
	if (watching) return;
	watching = true;
	const note = (text: unknown) => (errors.push(String(text).slice(0, 400)), errors.splice(0, errors.length - 5));
	window.addEventListener("error", event => event.message && note(`${event.message} ${(event.filename ?? "").split("/").slice(3).join("/")}:${event.lineno}`));
	window.addEventListener("unhandledrejection", event => note(event.reason?.stack ?? event.reason));
}

/** 太大的，或浏览器能看但格式少见的（如苹果的 HEIC），转成 JPEG 再传 */
async function fit(file: File): Promise<Blob> {
	if (TYPES.includes(file.type) && file.size <= MAX_IMAGE_BYTES) return file;
	const bitmap = await createImageBitmap(file).catch(() => null);
	if (!bitmap) throw new Error(`“${file.name}”打不开，请换成 PNG 或 JPG`);
	for (let side = 4096; side >= 1024; side /= 2) {
		const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height)), canvas = element("canvas", { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
		canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, "image/jpeg", 0.88));
		if (blob && blob.size <= MAX_IMAGE_BYTES) return blob;
	}
	throw new Error(`“${file.name}”太大了`);
}

async function send(path: string, init: RequestInit): Promise<any> {
	const response = await fetch(path, { ...init, headers: { "X-Noname": "1", ...init.headers } }).catch(() => null);
	if (!response) throw new Error("连不上服务器，请检查网络后再点一次提交");
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(data.error ?? "服务器没有响应");
	return data;
}

/** 没提交就关掉的内容先留着，下次打开还在 */
let draft: { text: string; images: File[] } = { text: "", images: [] };

export function openFeedback({ lib, game, get, _status }: any): void {
	if (document.getElementById("noname-feedback")) return;
	const box = element("dialog", { id: "noname-feedback", className: "ng-panel" });
	const text = element("textarea", { rows: 6, maxLength: MAX_TEXT, value: draft.text, placeholder: "遇到了什么问题？在哪一步出现的？\n截图可以直接粘贴，或拖进来。" });
	const count = element("small"), picker = element("input", { type: "file", accept: "image/*", multiple: true, hidden: true }), shots = element("div", { className: "ng-shots" }), note = element("p", { className: "ng-error" });
	note.setAttribute("role", "status");
	const add = element("button", { type: "button", className: "ng-shot-add", textContent: "＋ 图片", onclick: () => picker.click() });
	const submit = element("button", { className: "ng-btn small primary", textContent: "提交" }), cancel = element("button", { type: "button", className: "ng-btn small", textContent: "关闭", onclick: () => box.close() });
	const say = (value: string, good = false) => ((note.textContent = value), note.classList.toggle("good", good));
	const urls: string[] = [];
	const render = () => {
		count.textContent = `${text.value.length} / ${MAX_TEXT}`;
		urls.splice(0).forEach(url => URL.revokeObjectURL(url));
		shots.replaceChildren(
			...draft.images.map((file, i) => {
				const url = URL.createObjectURL(file);
				urls.push(url);
				const remove = element("button", { type: "button", textContent: "×", title: "去掉这张", onclick: () => (draft.images.splice(i, 1), render()) });
				return element("figure", {}, element("img", { src: url, alt: file.name }), remove);
			}),
			...(draft.images.length < MAX_IMAGES ? [add] : [])
		);
	};
	const take = (files: Iterable<File>) => {
		const images = [...files].filter(file => file.type.startsWith("image/") || /\.(heic|heif)$/i.test(file.name));
		if (!images.length) return false;
		if (draft.images.length + images.length > MAX_IMAGES) say(`最多 ${MAX_IMAGES} 张图片`);
		draft.images.push(...images.slice(0, MAX_IMAGES - draft.images.length));
		render();
		return true;
	};
	picker.onchange = () => (take(picker.files ?? []), (picker.value = ""));
	text.oninput = () => ((draft.text = text.value), (count.textContent = `${text.value.length} / ${MAX_TEXT}`));
	box.addEventListener("paste", event => take(event.clipboardData?.files ?? []) && event.preventDefault());
	box.addEventListener("dragover", event => event.preventDefault());
	box.addEventListener("drop", event => (event.preventDefault(), take(event.dataTransfer?.files ?? [])));

	const form = element(
		"form",
		{ method: "dialog" },
		element("h2", { className: "ng-title", textContent: "问题反馈" }),
		text,
		count,
		picker,
		shots,
		element("p", { className: "ng-hint", textContent: "会一起提交：你的账号名、所在界面、游戏模式、浏览器型号、窗口大小和最近的页面报错。" }),
		note,
		element("div", { className: "ng-actions" }, cancel, submit)
	);
	form.onsubmit = async event => {
		event.preventDefault();
		if (!text.value.trim() && !draft.images.length) return say("写几句话，或放一张截图");
		submit.disabled = true;
		try {
			const images: Blob[] = [];
			for (const file of draft.images) images.push(await fit(file));
			const mode = _status.connectMode ? lib.configOL?.mode : lib.config.mode;
			const where = window.inSplash ? "主界面" : _status.waitingForPlayer && !_status.gameStarted ? "房间" : game.onlinehall && !_status.gameStarted ? "联机大厅" : _status.connectMode ? "联机对局" : "单机对局";
			const context = { 界面: where, 模式: window.inSplash ? "" : `${get?.translation?.(mode) ?? mode} ${_status.mode ?? ""}`.trim(), 武将: [game.me?.name1, game.me?.name2].filter(Boolean).join("、"), 轮数: game.roundNumber || "", 游戏版本: lib.version, 浏览器: navigator.userAgent, 窗口: `${innerWidth}×${innerHeight} @${devicePixelRatio}`, 报错: errors.join("\n") };
			const { id } = await send("/account/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: text.value, context }) });
			for (const [n, image] of images.entries()) {
				say(`正在上传图片 ${n + 1} / ${images.length}`, true);
				await send(`/account/feedback/image?id=${id}&n=${n}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: image });
			}
			draft = { text: "", images: [] };
			text.value = "";
			render();
			say("已提交，谢谢", true);
			setTimeout(() => box.close(), 1500);
		} catch (error) {
			say((error as Error).message);
		}
		submit.disabled = false;
	};
	for (const type of ["keydown", "keyup"]) box.addEventListener(type, event => event.stopPropagation());
	for (const type of ["click", "touchend", "touchstart", "touchmove", "pointerdown", "mousedown", "wheel"]) box.addEventListener(type, event => event.stopPropagation(), { passive: true });
	box.onclose = () => (urls.forEach(url => URL.revokeObjectURL(url)), box.remove());
	box.append(form);
	document.body.append(box);
	render();
	box.showModal();
}
declare global {
	interface Window {
		inSplash?: boolean;
	}
}
