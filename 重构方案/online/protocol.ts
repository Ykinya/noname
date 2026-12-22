/**
 * 无名杀联机协议 v2。网关与浏览器共用本文件（浏览器拿到的是去掉类型后的版本）。
 *
 * 只在原有联机消息外包一层会话与序号，原消息原样放在 `p` 里。
 * 协商：客户端连接时带 `?nv=2`；v2 网关先发 `hi`，旧网关会直接发数组消息，客户端据此退回 v1。
 * 不用 WebSocket 子协议协商，因为旧网关用的 ws 库会不加区分地接受任何子协议。
 *
 * 为了能直接去掉类型运行，这里只用“可擦除”的 TypeScript 语法，并避开 Chromium 91 之后的特性。
 */

export const PROTOCOL_VERSION = 2;
export const VERSION_PARAM = "nv";

/** 收到这么多条消息后主动确认一次，避免单向流量把对方的重放缓冲撑满 */
export const ACK_EVERY = 50;

/** 原有联机消息的字符串，例如 '["result",{...}]' */
export type Payload = string;

export interface PeerState {
	/** 对应原协议的 wsid，恢复连接后不变 */
	connId: string;
	nickname: string;
	isHost: boolean;
	state: "online" | "suspended";
	/** 断线时，座位还会保留多久（毫秒） */
	graceMs: number;
}

// ── 网关 → 客户端 ──
export interface Hi {
	t: "hi";
	v: number;
}
export interface Welcome {
	t: "welcome";
	connId: string;
	/** 恢复会话的凭据，只发给本人 */
	token: string;
	/** true：旧会话已恢复，随后补发缺失消息；false：全新会话 */
	resumed: boolean;
	/** 网关已处理的最后一个上行序号 */
	ack: number;
	heartbeatMs: number;
	/** 同房间中处于断线状态的人 */
	peers: PeerState[];
	/** 网关支持的可选功能。"cast"：一条消息发给多人，见 CastMessage。旧网关没有这个字段 */
	features?: string[];
}
/** 房主 → 网关，放在 Message.p 里：同一内容发给多位玩家，只上传一次。网关拆成每人一条普通消息，接收方无感 */
export type CastMessage = ["server", "cast", string[], Payload];
export interface PeerFrame {
	t: "peer";
	peer: PeerState;
}
/** 会话已被终止（被房主断开、房间解散、消息异常等），不应再尝试恢复 */
export interface EndFrame {
	t: "end";
	reason: string;
}

// ── 客户端 → 网关 ──
export interface Hello {
	t: "hello";
	v: number;
	resume?: { connId: string; token: string; ack: number };
}
/** 主动离开（关闭页面、退出房间）：不保留座位 */
export interface Bye {
	t: "bye";
}

// ── 双向 ──
export interface Message {
	t: "msg";
	seq: number;
	ack: number;
	p: Payload;
}
export interface Ack {
	t: "ack";
	ack: number;
}
export interface Ping {
	t: "ping";
	ack: number;
}
export interface Pong {
	t: "pong";
	ack: number;
}

export type ServerFrame = Hi | Welcome | PeerFrame | EndFrame | Message | Ack | Ping | Pong;
export type ClientFrame = Hello | Bye | Message | Ack | Ping | Pong;

/** 发送方保存未确认消息的缓冲。断线恢复时从中补发。 */
export class ReplayBuffer {
	private frames: { seq: number; p: Payload }[] = [];
	private chars = 0;
	private lastSeq = 0;
	/** 已确认或已丢弃的最大序号；早于它的内容无法补发 */
	private floor = 0;
	private readonly maxFrames: number;
	private readonly maxChars: number;

	constructor(maxFrames: number, maxChars: number) {
		this.maxFrames = maxFrames;
		this.maxChars = maxChars;
	}

	push(p: Payload): number {
		const seq = ++this.lastSeq;
		this.frames.push({ seq, p });
		this.chars += p.length;
		while (this.frames.length > this.maxFrames || this.chars > this.maxChars) this.shift();
		return seq;
	}

	/** 对方确认已收到 seq 及之前的消息 */
	ack(seq: number): void {
		while (this.frames.length && this.frames[0].seq <= seq) this.shift();
	}

	/** 取出 seq 之后的消息；内容已丢弃或序号不合理时返回 null，此时会话不能恢复 */
	since(seq: number): { seq: number; p: Payload }[] | null {
		if (!Number.isInteger(seq) || seq < this.floor || seq > this.lastSeq) return null;
		return this.frames.filter(f => f.seq > seq);
	}

	private shift(): void {
		const first = this.frames.shift()!;
		this.chars -= first.p.length;
		this.floor = first.seq;
	}
}
