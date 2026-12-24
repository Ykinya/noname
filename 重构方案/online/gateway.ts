/**
 * 联机网关：大厅、房间、消息转发，以及 v2 客户端的断线保留与恢复。
 *
 * 大厅行为沿用上游 packages/server/src/server/createServer.ts（GPL-3.0，提交 4c12718），
 * 旧客户端（v1）可以照常连接，只是没有断线恢复。网关不解析、不保存对局内容，也不记录 IP。
 */
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { RawData } from "ws";
import { ACK_EVERY, PROTOCOL_VERSION, ReplayBuffer, VERSION_PARAM } from "./protocol.ts";
import type { PeerState, ServerFrame, Welcome } from "./protocol.ts";

export const defaults = {
	port: 8082,
	/** 监听哪个地址，留空表示所有网卡 */
	host: "",
	/** v2 心跳间隔 */
	heartbeatMs: 5_000,
	/** 多久没收到数据就提示“网络波动”，座位开始倒计时 */
	quietMs: 12_000,
	/** 多久没收到数据就丢弃旧的网络连接（会话仍保留） */
	deadMs: 30_000,
	peerGraceMs: 60_000,
	hostGraceMs: 120_000,
	/** 一局结束后，房主多久没回来就换下一位成员当房主 */
	takeOverMs: 40_000,
	/** 没有任何人回来时，房间保留多久 */
	restMs: 180_000,
	/** v1 客户端的心跳间隔；连续一次未回应即断开 */
	legacyHeartbeatMs: 25_000,
	/** 连接后多久必须完成握手 */
	keyTimeoutMs: 20_000,
	maxPayloadBytes: 8 * 1024 * 1024,
	replayMaxFrames: 5_000,
	replayMaxChars: 4 * 1024 * 1024,
	maxSessions: 300,
	/** 非房主每秒允许的消息数，以及可累积的突发量 */
	messagesPerSecond: 100,
	messageBurst: 2_000,
	/** 是否压缩。省房主的上传流量，代价是每个连接约 100 KB 内存 */
	compress: true,
};
export type GatewayOptions = Partial<typeof defaults> & {
	/**
	 * 启用账号时，凭浏览器带来的 Cookie 查出这个人的联机凭据，没登录返回 null。
	 * 凭据会发给房主（引擎靠它认座位），所以不能只凭它本身就相信对方是谁。
	 */
	identify?: (cookie: string | undefined) => Promise<string | null>;
};

interface Session {
	id: string;
	v2: boolean;
	token: string;
	socket: WebSocket | null;
	state: "online" | "suspended";
	suspendedAt: number;
	graceTimer?: NodeJS.Timeout;
	keyTimer?: NodeJS.Timeout;
	lastSeen: number;
	/** v1：上一次心跳还没有回应 */
	awaitingBeat: boolean;
	out: ReplayBuffer;
	seqIn: number;
	sinceAck: number;
	budget: number;
	budgetAt: number;
	/** 玩家的身份凭据（引擎里的 onlineKey）。不得发给其他人 */
	key?: string;
	/** 启用账号时，这条连接只能使用的凭据 */
	onlyKey?: string;
	nickname: string;
	avatar: string;
	status?: string;
	room?: Room;
	/** 所在房间的房主；房主自己和大厅里的人没有 */
	owner?: Session;
}

interface Room {
	/** 公开的房间号，由房主凭据单向推导，不能反推 */
	id: string;
	owner: Session;
	config?: any;
	/** 进过房间的人的凭据，开局后凭它回到原座位 */
	members: Set<string>;
	/** 一局结束，房主即将重载页面：return 会回来，handover 不回来了 */
	rest?: "return" | "handover";
	/** 重开的房间：上一局的人不用再过一遍进房间的检查；房主准备好之前先排队 */
	expected?: Set<string>;
	queue?: Set<Session>;
}

/** 一局结束后房主暂时不在的房间 */
interface Resting {
	id: string;
	hostKey?: string;
	hostName: string;
	config: any;
	members: Set<string>;
	waiting: Set<Session>;
	takeOver?: NodeJS.Timeout;
	expire?: NodeJS.Timeout;
}

interface Appointment {
	id: string;
	creator: string;
	nickname: string;
	avatar: string;
	utc: number;
	day: number;
	hour: number;
	content: string;
	members: string[];
}

const isString = (value: unknown): value is string => typeof value === "string";

export function createGateway(options: GatewayOptions = {}) {
	const cfg = { ...defaults, ...options };
	const secret = randomBytes(32);
	const sessions = new Map<string, Session>();
	const rooms = new Map<string, Room>();
	const resting = new Map<string, Resting>();
	/** 房间换过房主后，原房主的编号被占用，再开房要用新的编号 */
	const homeIds = new Map<string, string>();
	const appointments: Appointment[] = [];
	const stats = { resumed: 0, resumeFailed: 0, expired: 0 };

	/** 引擎的邀请链接用 /\d+/ 识别房间号，所以必须是纯数字 */
	const publicId = (key: string) => (createHmac("sha256", secret).update(key).digest().readUIntBE(0, 6) + 1e14).toString();
	const homeId = (key: string) => homeIds.get(key) ?? publicId(key);
	const newId = () => {
		let id;
		do id = randomInt(1e9, 1e10).toString();
		while (sessions.has(id));
		return id;
	};
	const cleanName = (name: unknown) => (isString(name) ? name.slice(0, 12) : "无名玩家");
	const cleanAvatar = (avatar: unknown) => (isString(avatar) ? avatar.slice(0, 200) : "caocao");

	// ── 发送 ──
	const sendFrame = (socket: WebSocket | null, frame: ServerFrame) => {
		if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
	};
	/** quoted 是 p 的 JSON 形式；同一内容发给多人时只转义一次 */
	const sendPayload = (s: Session, p: string, quoted = JSON.stringify(p)) => {
		if (!s.v2) {
			if (s.socket?.readyState === WebSocket.OPEN) s.socket.send(p);
			return;
		}
		const seq = s.out.push(p);
		s.sinceAck = 0;
		if (s.socket?.readyState === WebSocket.OPEN) s.socket.send(`{"t":"msg","seq":${seq},"ack":${s.seqIn},"p":${quoted}}`);
	};
	const send = (s: Session, ...args: unknown[]) => sendPayload(s, JSON.stringify(args));

	// ── 大厅列表 ──
	const roomList = () => {
		const count = new Map<Room, number>();
		for (const s of sessions.values()) if (s.room) count.set(s.room, (count.get(s.room) ?? 0) + 1);
		return [...rooms.values()].filter(r => r.config).map(r => [r.owner.nickname, r.owner.avatar, r.config, count.get(r) ?? 0, r.id]);
	};
	const clientList = () => [...sessions.values()].filter(s => s.key).map(s => [s.nickname, s.avatar, !s.room, s.status, s.id]);
	/** 约战列表含创建者和成员的凭据：本人看到自己的，其他人只看到推导后的编号 */
	const appointmentsFor = (viewer: Session) => {
		const mask = (key: string) => (key === viewer.key ? key : publicId(key));
		return appointments.map(a => ({ ...a, creator: mask(a.creator), members: a.members.map(mask) }));
	};
	const pruneAppointments = () => {
		const now = Date.now();
		for (let i = appointments.length - 1; i >= 0; i--) if (appointments[i].utc <= now) appointments.splice(i, 1);
	};
	const toLobby = (build: (s: Session) => unknown[]) => {
		for (const s of sessions.values()) if (!s.room) send(s, ...build(s));
	};
	const updateRooms = () => {
		const list = roomList(),
			clients = clientList();
		toLobby(() => ["updaterooms", list, clients]);
	};
	const updateClients = () => {
		const clients = clientList();
		toLobby(() => ["updateclients", clients]);
	};
	const updateAppointments = () => {
		pruneAppointments();
		toLobby(s => ["updateevents", appointmentsFor(s)]);
	};

	// ── 连接状态 ──
	const graceOf = (s: Session) => (s.room?.owner === s ? cfg.hostGraceMs : cfg.peerGraceMs);
	const peerState = (s: Session): PeerState => ({
		connId: s.id,
		nickname: s.nickname,
		isHost: s.room?.owner === s,
		state: s.state,
		graceMs: s.state === "suspended" ? Math.max(0, s.suspendedAt + graceOf(s) - Date.now()) : 0,
	});
	const notifyPeers = (s: Session) => {
		if (!s.room) return;
		const peer = peerState(s);
		for (const other of sessions.values()) if (other !== s && other.v2 && other.room === s.room) sendFrame(other.socket, { t: "peer", peer });
	};
	const suspend = (s: Session) => {
		if (s.state === "suspended") return;
		s.state = "suspended";
		s.suspendedAt = Date.now();
		s.graceTimer = setTimeout(() => {
			stats.expired++;
			end(s, "grace-expired");
		}, graceOf(s));
		notifyPeers(s);
	};
	const markOnline = (s: Session) => {
		if (s.state === "online") return;
		s.state = "online";
		clearTimeout(s.graceTimer);
		notifyPeers(s);
	};

	/** 彻底结束一个会话。对其他人而言，等同于旧协议里的“连接已关闭”。 */
	function end(s: Session, reason: string) {
		if (!sessions.delete(s.id)) return;
		clearTimeout(s.graceTimer);
		clearTimeout(s.keyTimer);
		const { room, owner, socket } = s;
		s.socket = null;
		s.room = s.owner = undefined;
		leaveQueues(s);
		if (socket) {
			if (s.v2) sendFrame(socket, { t: "end", reason });
			socket.close(1000, reason);
		}
		if (owner) send(owner, "onclose", s.id);
		if (room?.owner === s) {
			rooms.delete(room.id);
			if (room.rest) restRoom(room, s);
			for (const member of sessions.values()) {
				if (member.room !== room) continue;
				// 房间没了但会话还在；引擎收到 selfclose 后会自行断开并重载
				member.room = member.owner = undefined;
				send(member, "selfclose");
			}
		}
		if (room) updateRooms();
		else updateClients();
	}

	// ── 一局结束后保留房间 ──
	function leaveQueues(s: Session) {
		for (const rest of resting.values()) if (rest.waiting.delete(s)) scheduleExpiry(rest);
		for (const room of rooms.values()) room.queue?.delete(s);
	}
	const forget = (rest: Resting) => {
		clearTimeout(rest.takeOver);
		clearTimeout(rest.expire);
		resting.delete(rest.id);
	};
	const scheduleExpiry = (rest: Resting) => {
		clearTimeout(rest.expire);
		if (!rest.waiting.size) rest.expire = setTimeout(() => forget(rest), cfg.restMs);
	};
	function restRoom(room: Room, host: Session) {
		const rest: Resting = { id: room.id, hostKey: room.rest === "return" ? host.key : undefined, hostName: host.nickname, config: room.config, members: new Set([...room.members, ...(host.key ? [host.key] : [])]), waiting: new Set(room.queue) };
		resting.set(room.id, rest);
		scheduleExpiry(rest);
		if (!rest.hostKey) return handOver(rest);
		rest.takeOver = setTimeout(() => {
			rest.hostKey = undefined;
			handOver(rest);
		}, cfg.takeOverMs);
	}
	/** 房主不回来了：让第一位等着的成员当房主 */
	function handOver(rest: Resting) {
		const next = [...rest.waiting].find(s => s.state === "online");
		if (next) reopen(rest, next);
	}
	function reopen(rest: Resting, s: Session) {
		rest.waiting.delete(s);
		const mine = rest.hostKey === s.key, queue = new Set(rest.waiting);
		forget(rest);
		if (!mine) homeIds.set(s.key!, rest.id);
		delete s.status;
		s.room = { id: rest.id, owner: s, members: new Set(), expected: rest.members, queue };
		rooms.set(rest.id, s.room);
		// 原房主用自己的设置；接手的人没有，要一并给他
		mine ? send(s, "createroom", rest.id) : send(s, "createroom", rest.id, rest.config);
		for (const waiting of queue) send(waiting, "waitroom", s.nickname);
		updateRooms();
	}
	function join(s: Session, room: Room) {
		s.room = room;
		s.owner = room.owner;
		delete s.status;
		room.members.add(s.key!);
		send(room.owner, "onconnection", s.id);
	}

	// ── 大厅指令（["server", 指令, ...参数]） ──
	const handlers: Record<string, (s: Session, ...args: any[]) => void> = {
		key(s, info) {
			const key = Array.isArray(info) ? info[0] : undefined;
			if (!isString(key) || !key || key.length > 100 || (s.onlyKey && s.onlyKey !== key)) {
				send(s, "denied", "key");
				return end(s, "bad-key");
			}
			// 凭据在会话内不可更换，否则可以冒充别人返回房间
			if (s.key && s.key !== key) return end(s, "key-changed");
			s.key = key;
			clearTimeout(s.keyTimer);
			// 之前发出的约战列表里没有本人标记，补发一次
			send(s, "updateevents", appointmentsFor(s));
		},
		create(s, _key, nickname, avatar) {
			if (!s.key || s.room) return;
			createRoom(s, nickname, avatar);
		},
		enter(s, id, nickname, avatar) {
			if (!s.key || s.room) return;
			const room = isString(id) ? rooms.get(id) : undefined;
			if (!room) {
				const rest = isString(id) ? resting.get(id) : undefined;
				if (rest?.members.has(s.key)) {
					s.nickname = cleanName(nickname);
					s.avatar = cleanAvatar(avatar);
					clearTimeout(rest.expire);
					// 房主回来了，或者没有房主了、第一个到的人接手
					if (!rest.hostKey || rest.hostKey === s.key) return reopen(rest, s);
					rest.waiting.add(s);
					return send(s, "waitroom", rest.hostName);
				}
				// 房主重开一局：页面重载后会要求“进入”自己原来的房间
				if (id === homeId(s.key)) return createRoom(s, nickname, avatar);
				return send(s, "enterroomfailed");
			}
			// 房主正在重开；或者这局已经打完、房主还没重载页面。后一种若照常放行，会把人接回打完的那局里
			if (room.rest ? room.members.has(s.key) : !room.config && room.expected?.has(s.key)) {
				s.nickname = cleanName(nickname);
				s.avatar = cleanAvatar(avatar);
				(room.queue ??= new Set()).add(s);
				return send(s, "waitroom", room.owner.nickname);
			}
			const { config } = room;
			const returning = !!config?.gameStarted && room.members.has(s.key);
			if (!config || (config.gameStarted && !returning && !(config.observe && config.observeReady))) return send(s, "enterroomfailed");

			// 先结清同一玩家的旧连接，再通知房主有新连接。顺序反过来，迟到的 onclose 会把刚回来的人又标成离线。
			if (returning) for (const old of [...sessions.values()]) if (old !== s && old.room === room && old.owner && old.key === s.key) end(old, "replaced");

			s.nickname = cleanName(nickname);
			s.avatar = cleanAvatar(avatar);
			join(s, room);
			updateRooms();
		},
		/** 一局结束，房主要重载页面了。leaving：不回来了，换人当房主 */
		rest(s, leaving) {
			if (s.room?.owner === s && s.room.config?.gameStarted) s.room.rest = leaving === true ? "handover" : "return";
		},
		stopwaiting(s) {
			leaveQueues(s);
		},
		changeAvatar(s, nickname, avatar) {
			s.nickname = cleanName(nickname);
			s.avatar = cleanAvatar(avatar);
			updateClients();
		},
		config(s, config) {
			if (!s.room || s.room.owner !== s || !config || typeof config !== "object") return;
			s.room.config = config;
			// 房主准备好了，把等着的人接进来
			for (const waiting of s.room.queue ?? []) if (!waiting.room && sessions.get(waiting.id) === waiting) join(waiting, s.room);
			s.room.queue?.clear();
			updateRooms();
		},
		status(s, text) {
			if (isString(text)) s.status = text.slice(0, 200);
			else delete s.status;
			updateClients();
		},
		send(s, id, message) {
			const target = sessions.get(id);
			if (target?.owner === s && isString(message)) sendPayload(target, message);
		},
		/** 同一内容发给多人（引擎补丁 E5）。只发给自己房间里的人，重复的编号只发一次 */
		cast(s, ids, message) {
			if (!Array.isArray(ids) || !isString(message)) return;
			const quoted = JSON.stringify(message);
			for (const id of new Set(ids)) {
				const target = sessions.get(id);
				if (target?.owner === s) sendPayload(target, message, quoted);
			}
		},
		close(s, id) {
			const target = sessions.get(id);
			// 开局后房主断开某人，是因为他超时未操作；客户端据此决定是否自动重新进入
			if (target?.owner === s) end(target, s.room?.config?.gameStarted ? "timeout" : "closed-by-host");
		},
		events(s, info, key, type) {
			if (!s.key || key !== s.key) return;
			pruneAppointments();
			if (isString(info)) {
				const item = appointments.find(a => a.id === info);
				if (!item) return;
				const index = item.members.indexOf(key);
				if (type === "join" && index < 0 && item.members.length < 100) item.members.push(key);
				else if (type === "leave" && index >= 0) {
					item.members.splice(index, 1);
					if (!item.members.length) appointments.splice(appointments.indexOf(item), 1);
				} else return;
			} else {
				if (!info || typeof info !== "object" || !isString(info.content) || ![info.utc, info.day, info.hour].every(Number.isFinite)) return;
				if (appointments.length >= 20) return send(s, "eventsdenied", "total");
				if (info.utc <= Date.now()) return send(s, "eventsdenied", "time");
				appointments.unshift({
					id: newId(),
					creator: key,
					nickname: cleanName(info.nickname),
					avatar: cleanAvatar(info.avatar),
					utc: info.utc,
					day: info.day,
					hour: info.hour,
					content: info.content.slice(0, 200),
					members: [key],
				});
			}
			updateAppointments();
		},
	};

	function createRoom(s: Session, nickname: unknown, avatar: unknown) {
		let id = homeId(s.key!);
		const existing = rooms.get(id);
		if (existing?.owner.key === s.key) end(existing!.owner, "replaced");
		// 自己的编号正被接手的人用着：换一个新的
		else if (existing || resting.has(id)) homeIds.set(s.key!, (id = publicId(randomBytes(16).toString("hex"))));
		s.nickname = cleanName(nickname);
		s.avatar = cleanAvatar(avatar);
		delete s.status;
		s.room = { id, owner: s, members: new Set() };
		rooms.set(id, s.room);
		send(s, "createroom", id);
		updateRooms();
	}

	/** 处理一条原有协议的消息 */
	const handlePayload = (s: Session, p: string) => {
		if (s.owner) return send(s.owner, "onmessage", s.id, p);
		const now = Date.now();
		if (s.room?.owner !== s) {
			s.budget = Math.min(cfg.messageBurst, s.budget + ((now - s.budgetAt) / 1000) * cfg.messagesPerSecond);
			s.budgetAt = now;
			if (--s.budget < 0) return end(s, "rate-limited");
		}
		let message;
		try {
			message = JSON.parse(p);
		} catch {
			return;
		}
		if (!Array.isArray(message) || message[0] !== "server") return;
		if (isString(message[1]) && Object.hasOwn(handlers, message[1])) handlers[message[1]](s, ...message.slice(2));
	};

	// ── 连接 ──
	const createSession = (socket: WebSocket, v2: boolean, onlyKey?: string): Session | null => {
		if (sessions.size >= cfg.maxSessions) {
			socket.close(1013, "full");
			return null;
		}
		const now = Date.now();
		const s: Session = {
			id: newId(),
			v2,
			token: randomBytes(24).toString("base64url"),
			onlyKey,
			socket,
			state: "online",
			suspendedAt: 0,
			lastSeen: now,
			awaitingBeat: false,
			out: new ReplayBuffer(cfg.replayMaxFrames, cfg.replayMaxChars),
			seqIn: 0,
			sinceAck: 0,
			budget: cfg.messageBurst,
			budgetAt: now,
			nickname: "无名玩家",
			avatar: "caocao",
		};
		s.keyTimer = setTimeout(() => {
			send(s, "denied", "key");
			end(s, "key-timeout");
		}, cfg.keyTimeoutMs);
		sessions.set(s.id, s);
		return s;
	};
	const greet = (s: Session) => {
		pruneAppointments();
		send(s, "roomlist", roomList(), appointmentsFor(s), clientList(), s.id);
	};

	const acceptLegacy = (socket: WebSocket, onlyKey?: string) => {
		const s = createSession(socket, false, onlyKey);
		if (!s) return;
		greet(s);
		const beat = setInterval(() => {
			if (s.awaitingBeat) return socket.terminate();
			s.awaitingBeat = true;
			if (socket.readyState === WebSocket.OPEN) socket.send("heartbeat");
		}, cfg.legacyHeartbeatMs);
		socket.on("message", (data: RawData) => {
			const text = data.toString();
			if (text === "heartbeat") s.awaitingBeat = false;
			else if (sessions.get(s.id) === s) handlePayload(s, text);
		});
		socket.on("close", () => {
			clearInterval(beat);
			end(s, "closed");
		});
	};

	const canResume = (resume: any): Session | null => {
		if (!resume || !isString(resume.connId) || !isString(resume.token)) return null;
		const s = sessions.get(resume.connId);
		if (!s?.v2) return null;
		const given = Buffer.from(resume.token),
			expected = Buffer.from(s.token);
		if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
		return s;
	};

	const acceptV2 = (socket: WebSocket, onlyKey?: string) => {
		let s: Session | null = null;
		const helloTimer = setTimeout(() => socket.terminate(), cfg.keyTimeoutMs);
		sendFrame(socket, { t: "hi", v: PROTOCOL_VERSION });

		const hello = (frame: any) => {
			clearTimeout(helloTimer);
			let old = canResume(frame.resume);
			if (old && old.onlyKey !== onlyKey) old = null; // 换了账号，不能接上别人的会话
			const missing = old?.out.since(frame.resume.ack);
			if (old && !missing) end(old, "replay-gap");
			if (frame.resume) missing ? stats.resumed++ : stats.resumeFailed++;
			if (old && missing) {
				s = old;
				const previous = s.socket;
				s.socket = socket;
				s.lastSeen = Date.now();
				previous?.terminate();
				s.out.ack(frame.resume.ack);
			} else {
				s = createSession(socket, true, onlyKey);
				if (!s) return;
			}
			const welcome: Welcome = {
				t: "welcome",
				connId: s.id,
				token: s.token,
				resumed: !!missing,
				ack: s.seqIn,
				heartbeatMs: cfg.heartbeatMs,
				features: ["cast", "rooms"],
				peers: s.room ? [...sessions.values()].filter(o => o !== s && o.room === s!.room && o.state === "suspended").map(peerState) : [],
			};
			sendFrame(socket, welcome);
			if (missing) {
				for (const { seq, p } of missing) sendFrame(socket, { t: "msg", seq, ack: s.seqIn, p });
				markOnline(s);
			} else if (frame.resume) {
				// 旧会话恢复不了：客户端会重载页面，这个新会话不会再用到
				end(s, "resume-failed");
			} else greet(s);
		};

		socket.on("message", (data: RawData) => {
			let frame: any;
			try {
				frame = JSON.parse(data.toString());
			} catch {
				return socket.close(1002, "bad-frame");
			}
			if (!s) {
				if (frame?.t !== "hello" || frame.v !== PROTOCOL_VERSION) return socket.close(1002, "expected-hello");
				return hello(frame);
			}
			// 已被新连接取代，或会话已结束
			if (s.socket !== socket) return;
			s.lastSeen = Date.now();
			markOnline(s);
			if (Number.isInteger(frame.ack)) s.out.ack(frame.ack);
			switch (frame.t) {
				case "ping":
					return sendFrame(socket, { t: "pong", ack: s.seqIn });
				case "bye":
					return end(s, "bye");
				case "msg":
					if (!isString(frame.p) || !Number.isInteger(frame.seq)) return socket.close(1002, "bad-frame");
					if (frame.seq <= s.seqIn) return; // 重连补发的重复消息
					if (frame.seq !== s.seqIn + 1) return end(s, "sequence-gap");
					s.seqIn = frame.seq;
					if (++s.sinceAck >= ACK_EVERY) {
						s.sinceAck = 0;
						sendFrame(socket, { t: "ack", ack: s.seqIn });
					}
					return handlePayload(s, frame.p);
			}
		});
		socket.on("close", () => {
			clearTimeout(helloTimer);
			if (!s || s.socket !== socket) return;
			s.socket = null;
			suspend(s);
		});
	};

	// v2 心跳与断线检测
	const sweep = () => {
		const now = Date.now();
		for (const s of sessions.values()) {
			if (!s.v2 || !s.socket) continue;
			const quiet = now - s.lastSeen;
			// 对方收得太慢，积压超过两倍重放上限时也断开，让它重连后走补发或快照
			if (quiet > cfg.deadMs || s.socket.bufferedAmount > cfg.replayMaxChars * 2) {
				s.socket.terminate();
				continue;
			}
			if (quiet > cfg.quietMs) suspend(s);
			sendFrame(s.socket, { t: "ping", ack: s.seqIn });
		}
	};

	// 状态页只含计数，不含身份信息；入口只转发联机路径，所以外网访问不到
	const http = createHttpServer((req, res) => {
		if (req.url !== "/healthz") return res.writeHead(426).end();
		const body = JSON.stringify({ sessions: sessions.size, suspended: [...sessions.values()].filter(s => s.state === "suspended").length, rooms: rooms.size, playing: [...rooms.values()].filter(r => r.config?.gameStarted).length, ...stats });
		res.writeHead(200, { "Content-Type": "application/json" }).end(body);
	});
	const { identify } = options, identified = new WeakMap<IncomingMessage, string>();
	const wss = new WebSocketServer({
		server: http,
		...(identify && {
			verifyClient: ({ req }: { req: IncomingMessage }, done: (ok: boolean, code?: number) => void) =>
				void identify(req.headers.cookie).then(
					key => (key ? (identified.set(req, key), done(true)) : done(false, 401)),
					() => done(false, 503) // 账号服务正在重启：客户端会自己重试
				),
		}),
		maxPayload: cfg.maxPayloadBytes, // 按解压后的大小计算，压缩炸弹同样会被拒绝
		// 用较小的窗口换内存；短消息不值得压
		perMessageDeflate: cfg.compress && { threshold: 512, serverMaxWindowBits: 13, clientMaxWindowBits: 13, zlibDeflateOptions: { level: 4, memLevel: 6 }, concurrencyLimit: 4 },
	});
	wss.on("connection", (socket, req) => {
		socket.on("error", () => {}); // 随后必有 close 事件，在那里处理
		const v2 = new URL(req.url ?? "/", "http://localhost").searchParams.get(VERSION_PARAM) === String(PROTOCOL_VERSION);
		(v2 ? acceptV2 : acceptLegacy)(socket, identified.get(req));
	});
	let sweepTimer: NodeJS.Timeout | undefined;

	return {
		/** 返回实际监听的端口 */
		start: () =>
			new Promise<number>((resolve, reject) => {
				http.once("error", reject);
				http.listen(cfg.port, cfg.host || undefined, () => {
					http.off("error", reject);
					sweepTimer = setInterval(sweep, cfg.heartbeatMs);
					resolve((http.address() as { port: number }).port);
				});
			}),
		stop: () =>
			new Promise<void>(resolve => {
				clearInterval(sweepTimer);
				// 不发 end：客户端会重连，等新进程启动后重新进入
				for (const s of sessions.values()) {
					clearTimeout(s.graceTimer);
					clearTimeout(s.keyTimer);
					s.socket = null; // 避免随后的 close 事件又启动保留计时
				}
				sessions.clear();
				rooms.clear();
				for (const rest of [...resting.values()]) forget(rest);
				for (const socket of wss.clients) socket.terminate();
				wss.close();
				http.close(() => resolve());
			}),
	};
}
