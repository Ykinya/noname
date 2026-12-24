/**
 * 在大厅、房间里空闲时，提前下载牌局里一定会用到的图片（卡牌、标记、常见动画）。
 * 一张一张来，不和别的下载抢；清单由 tools/capture-media.mjs 从真实牌局里统计出来。
 */
let started = false;

export function warmUp(busy: () => boolean): void {
	const connection = (navigator as any).connection;
	if (started || connection?.saveData || /2g/.test(connection?.effectiveType ?? "")) return;
	started = true;
	setTimeout(async () => {
		const list: string[] = await fetch("/online/common-media.json").then(r => (r.ok ? r.json() : [])).catch(() => []);
		for (const url of list) {
			// 牌局里要用的先下；页面切到后台时也停一停
			while (busy() || document.hidden) await new Promise(resolve => setTimeout(resolve, 3_000));
			await new Promise(resolve => {
				// 用图片而不是 fetch：请求头和真正使用时一样，缓存才对得上
				const image = new Image();
				image.fetchPriority = "low";
				image.onload = image.onerror = resolve;
				image.src = url;
			});
		}
	}, 5_000);
}
