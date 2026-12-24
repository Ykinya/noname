/**
 * 手机适配：竖着拿时提示横过来（牌桌是横向排的，竖屏会缩到看不清），能自动转的直接帮玩家转；避开刘海。
 * 登录页、后台和设置界面本身支持竖屏，不归这里管。
 */
const DISMISSED = "noname_portrait_ok";

const portrait = matchMedia("(orientation: portrait) and (pointer: coarse)");

// 页面声明了铺满刘海区域，横屏时靠边的武将会被挡住。去掉以后由浏览器自己留出安全边距，触摸坐标也不会错位
const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
if (viewport) viewport.content = viewport.content.replace(/,?\s*viewport-fit=cover/, "");

function build(): HTMLElement {
	const node = document.createElement("div");
	node.id = "noname-rotate";
	node.setAttribute("role", "dialog");
	node.setAttribute("aria-label", "请把手机横过来");
	node.innerHTML = `
		<svg viewBox="0 0 120 120" width="120" height="120" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			<g class="ng-phone"><rect x="40" y="22" width="40" height="76" rx="7"/><path d="M55 88H65"/></g>
			<path d="M96 40a42 42 0 0 1 0 40M96 80l-9-6M96 80l5-10" stroke-width="4"/>
		</svg>
		<h1 class="ng-title">请把手机横过来</h1>
		<p>牌桌是横着排的，横屏才看得清</p>
		<button type="button" class="ng-btn primary" data-act="turn">全屏横过来</button>
		<button type="button" class="ng-btn small" data-act="stay">就这样玩</button>`;
	const turn = node.querySelector<HTMLElement>('[data-act="turn"]')!, orientation = screen.orientation as any;
	// iPhone 的浏览器不允许网页转屏，只能由玩家自己转
	if (!document.documentElement.requestFullscreen || !orientation?.lock) turn.hidden = true;
	turn.onclick = async () => {
		try {
			await document.documentElement.requestFullscreen({ navigationUI: "hide" });
			await orientation.lock("landscape");
		} catch {
			node.querySelector("p")!.textContent = "这台手机不让网页自动转屏，请打开手机的“自动旋转”再横过来";
			turn.hidden = true;
			if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
		}
	};
	node.querySelector<HTMLElement>('[data-act="stay"]')!.onclick = () => {
		sessionStorage.setItem(DISMISSED, "1");
		update();
	};
	return node;
}

let node: HTMLElement | null = null;
function update(): void {
	const needed = portrait.matches && !sessionStorage.getItem(DISMISSED);
	if (needed && !node) document.body.append((node = build()));
	else if (!needed && node) {
		node.remove();
		node = null;
	}
}
portrait.addEventListener("change", update);
document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", update) : update();
