/**
 * 浏览器端的 WebSocket 替身。引擎把它当普通 WebSocket 用；网络中断时它在后台重连并补发，
 * 引擎看到的始终是同一条连接。只有会话确实无法恢复时，才触发 onclose 让引擎走原来的重载流程。
 *
 * 连到不支持 v2 的服务器时，自动退化为直接转发。
 */
import { ACK_EVERY, PROTOCOL_VERSION, ReplayBuffer, VERSION_PARAM } from "./protocol.ts";
import type { ClientFrame, PeerState, Welcome } from "./protocol.ts";

/** 重载后自动重新连接的标记，由 mode/connect.js 的补丁读取 */
export const REJOIN_FLAG = "noname_online_rejoin";

/** 与引擎交互的几个入口，避免本文件依赖引擎 */
export interface EngineHooks {
	isAuto(): boolean;
	toggleAuto(): void;
}

const RETRY_DELAYS = [0, 500, 1000, 2000, 4000, 5000];
const ATTEMPT_TIMEOUT = 8_000;
/** 这些原因说明是“被动掉出对局”，重载后值得自动回去；被踢、被另一个标签页取代则不该 */
const REJOIN_REASONS = ["timeout", "resume-failed", "replay-gap", "sequence-gap", "grace-expired"];

type Mode = "connecting" | "v1" | "v2" | "closed";

class OnlineSocket {
	readyState = 0;
	onopen: ((event: unknown) => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	onerror: ((event: unknown) => void) | null = null;
	onclose: ((event: unknown) => void) | null = null;

	private readonly url: string;
	private readonly hooks: EngineHooks;
	private mode: Mode = "connecting";
	private socket: WebSocket | null = null;
	private linked = false;
	private session: { connId: string; token: string } | null = null;
	private out = new ReplayBuffer(5_000, 8 * 1024 * 1024);
	private seqIn = 0;
	private sinceAck = 0;
	private lastSeen = 0;
	private heartbeatMs = 5_000;
	private features: string[] = [];
	private retries = 0;
	private retryTimer = 0;
	private attemptTimer = 0;
	private readonly watchTimer: number;
	/** 本机最近一次恢复连接的时间；断线期间为 Infinity */
	private selfResumedAt = 0;
	private readonly peers = new Map<string, { peer: PeerState; at: number; resumedAt: number }>();
	private autoBeforeDrop = false;
	private readonly notice = new Notice();
	private readonly wake = () => {
		if (document.visibilityState !== "hidden") this.check(true);
	};
	private readonly leave = (event: PageTransitionEvent) => {
		// 页面正在离开：告诉网关不必保留座位。不触发 onclose，和原生行为一致
		if (event.persisted || this.mode === "closed") return;
		if (this.linked) this.frame({ t: "bye" });
		this.mode = "closed";
		this.dispose();
	};

	constructor(url: string, hooks: EngineHooks) {
		const target = new URL(url);
		target.searchParams.set(VERSION_PARAM, String(PROTOCOL_VERSION));
		this.url = target.href;
		this.hooks = hooks;
		this.watchTimer = window.setInterval(() => this.check(false), 2_000);
		window.addEventListener("online", this.wake);
		window.addEventListener("pagehide", this.leave);
		document.addEventListener("visibilitychange", this.wake);
		this.attempt();
	}

	// ── 引擎使用的接口 ──
	send(data: string): void {
		if (this.mode === "v1") return this.socket?.send(data);
		if (this.mode !== "v2") return;
		const seq = this.out.push(data);
		this.sinceAck = 0;
		if (this.linked) this.frame({ t: "msg", seq, ack: this.seqIn, p: data });
	}

	/** 能否用 cast。旧服务器不支持时，引擎补丁会改回逐人发送 */
	get canCast(): boolean {
		return this.mode === "v2" && this.features.includes("cast");
	}

	/** 网关能否在一局结束后保留房间 */
	get keepsRooms(): boolean {
		return this.mode === "v2" && this.features.includes("rooms");
	}

	/** 把同一内容发给多位玩家，只上传一次 */
	cast(connIds: string[], message: string): void {
		this.send(JSON.stringify(["server", "cast", connIds, message]));
	}

	close(): void {
		if (this.mode === "closed") return;
		if (this.linked) this.frame({ t: "bye" });
		this.finish();
	}

	/**
	 * 房主询问某位玩家后超时了，还应该再等多久（毫秒）。0 表示不再等，按原流程转托管。
	 * 玩家或房主自己断线时继续等；恢复后重新给一次完整时限，因为题目可能刚刚才送到。
	 */
	holdFor(connId: string, askedAt: number, limit: number): number {
		if (this.mode !== "v2") return 0;
		const entry = this.peers.get(connId);
		if (!this.linked || entry?.peer.state === "suspended") return 1_000;
		const resumedAt = Math.max(this.selfResumedAt, entry?.resumedAt ?? 0);
		return resumedAt > askedAt ? Math.max(0, resumedAt + limit - Date.now()) : 0;
	}

	// ── 建立连接 ──
	private attempt(): void {
		clearTimeout(this.retryTimer);
		clearTimeout(this.attemptTimer);
		let socket: WebSocket;
		try {
			socket = new WebSocket(this.url);
		} catch (error) {
			// 首次连接时地址不合法：和原生 WebSocket 一样直接抛出
			if (!this.session) {
				this.dispose();
				throw error;
			}
			return this.retry();
		}
		this.socket = socket;
		this.attemptTimer = window.setTimeout(() => this.drop(socket), ATTEMPT_TIMEOUT);
		socket.onmessage = event => {
			if (this.socket === socket) this.receive(String(event.data));
		};
		socket.onclose = () => {
			if (this.socket === socket) this.drop(socket);
		};
	}

	/** 当前网络连接不能再用了 */
	private drop(socket: WebSocket): void {
		clearTimeout(this.attemptTimer);
		socket.onmessage = socket.onclose = null;
		socket.close();
		this.socket = null;
		if (this.mode !== "v2") {
			// 还没连上，或是没有恢复能力的 v1：照原样报告
			if (this.mode === "connecting") this.onerror?.({ type: "error" });
			return this.finish();
		}
		if (this.linked) {
			this.linked = false;
			this.autoBeforeDrop = this.hooks.isAuto();
			this.retries = 0;
		}
		this.showNotice();
		this.retry();
	}

	private retry(): void {
		const base = RETRY_DELAYS[Math.min(this.retries++, RETRY_DELAYS.length - 1)];
		// 加随机抖动，避免网关重启时所有人同时涌入
		this.retryTimer = window.setTimeout(() => this.attempt(), base * (0.7 + Math.random() * 0.6));
	}

	private check(wokeUp: boolean): void {
		if (this.mode !== "v2") return;
		if (!this.linked) {
			// 切回前台或网络恢复时立即重试，不等退避时间；正在进行的尝试不打断
			if (wokeUp && !this.socket) this.attempt();
			return this.showNotice();
		}
		const idle = Date.now() - this.lastSeen;
		if (this.socket && idle > this.heartbeatMs * (wokeUp ? 1.5 : 3)) this.drop(this.socket);
		this.showNotice();
	}

	// ── 接收 ──
	private receive(data: string): void {
		this.lastSeen = Date.now();
		if (this.mode === "v1") return this.onmessage?.({ data });
		let frame: any = null;
		try {
			frame = JSON.parse(data);
		} catch {}
		if (this.mode === "connecting" && (!frame || Array.isArray(frame) || typeof frame !== "object")) {
			// 旧服务器：不发 hi，直接发数组或 "heartbeat"
			clearTimeout(this.attemptTimer);
			this.mode = "v1";
			this.opened();
			return this.onmessage?.({ data });
		}
		if (!frame) return;
		if (Number.isInteger(frame.ack) && this.linked) this.out.ack(frame.ack);
		switch (frame.t) {
			case "hi":
				return this.frame({ t: "hello", v: PROTOCOL_VERSION, ...(this.session && { resume: { ...this.session, ack: this.seqIn } }) });
			case "welcome":
				return this.welcome(frame);
			case "ping":
				return this.frame({ t: "pong", ack: this.seqIn });
			case "peer":
				return this.updatePeer(frame.peer);
			case "end":
				return this.finish(frame.reason);
			case "msg":
				if (frame.seq <= this.seqIn) return;
				if (frame.seq !== this.seqIn + 1) return this.finish("sequence-gap");
				this.seqIn = frame.seq;
				if (++this.sinceAck >= ACK_EVERY) {
					this.sinceAck = 0;
					this.frame({ t: "ack", ack: this.seqIn });
				}
				this.onmessage?.({ data: frame.p });
		}
	}

	private welcome(frame: Welcome): void {
		clearTimeout(this.attemptTimer);
		this.heartbeatMs = frame.heartbeatMs;
		this.features = frame.features ?? [];
		if (!this.session) {
			this.session = { connId: frame.connId, token: frame.token };
			this.mode = "v2";
			this.linked = true;
			return this.opened();
		}
		const missing = frame.resumed ? this.out.since(frame.ack) : null;
		if (!missing) return this.finish("resume-failed");

		this.linked = true;
		this.selfResumedAt = Date.now();
		this.out.ack(frame.ack);
		this.peers.clear();
		for (const peer of frame.peers) this.updatePeer(peer);
		for (const { seq, p } of missing) this.frame({ t: "msg", seq, ack: this.seqIn, p });
		// 断线期间倒计时走完会自动进入托管，回来后替玩家取消。必须在处理补发消息之前。
		if (!this.autoBeforeDrop && this.hooks.isAuto()) this.hooks.toggleAuto();
		this.showNotice();
	}

	private updatePeer(peer: PeerState): void {
		const before = this.peers.get(peer.connId);
		this.peers.set(peer.connId, { peer, at: Date.now(), resumedAt: peer.state === "online" ? Date.now() : (before?.resumedAt ?? 0) });
		this.showNotice();
	}

	// ── 状态 ──
	private opened(): void {
		this.readyState = 1;
		this.onopen?.({ type: "open" });
	}

	/** 会话到此为止，通知引擎 */
	private finish(reason?: string): void {
		if (this.mode === "closed") return;
		this.mode = "closed";
		this.readyState = 3;
		this.linked = false;
		if (reason && REJOIN_REASONS.includes(reason)) sessionStorage.setItem(REJOIN_FLAG, "1");
		const socket = this.socket;
		this.socket = null;
		if (socket) {
			socket.onmessage = socket.onclose = null;
			socket.close();
		}
		this.dispose();
		// 原生 WebSocket 的 onclose 总是异步触发，引擎里有代码依赖这一点
		setTimeout(() => this.onclose?.({ type: "close", reason }), 0);
	}

	private dispose(): void {
		clearInterval(this.watchTimer);
		clearTimeout(this.retryTimer);
		clearTimeout(this.attemptTimer);
		window.removeEventListener("online", this.wake);
		window.removeEventListener("pagehide", this.leave);
		document.removeEventListener("visibilitychange", this.wake);
		this.notice.hide();
	}

	private frame(frame: ClientFrame): void {
		if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(frame));
	}

	private showNotice(): void {
		if (!this.linked) return this.notice.show(navigator.onLine === false ? "网络已断开，恢复后会自动重连" : "连接中断，正在恢复……");
		const lines: string[] = [];
		for (const { peer, at } of this.peers.values()) {
			if (peer.state !== "suspended") continue;
			const left = Math.max(0, Math.ceil((peer.graceMs - (Date.now() - at)) / 1000));
			lines.push(`${peer.isHost ? "房主 " : ""}${peer.nickname} 网络波动，座位保留 ${left} 秒`);
		}
		lines.length ? this.notice.show(lines.join("\n")) : this.notice.hide();
	}
}

/** 屏幕顶部的提示条。只用内联样式，不受主题影响，也不挡操作 */
class Notice {
	private node: HTMLElement | null = null;

	show(text: string): void {
		if (!this.node) {
			this.node = document.createElement("div");
			this.node.setAttribute("role", "status");
			this.node.id = "noname-online-notice";
			this.node.style.cssText =
				"position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:100000;padding:6px 14px;border-radius:6px;background:rgba(0,0,0,.78);color:#fff;font:14px/1.5 sans-serif;white-space:pre;text-align:center;pointer-events:none";
			document.body.appendChild(this.node);
		}
		if (this.node.textContent !== text) this.node.textContent = text;
	}

	hide(): void {
		this.node?.remove();
		this.node = null;
	}
}

export const createOnlineSocket = (url: string, hooks: EngineHooks) => new OnlineSocket(url, hooks);
