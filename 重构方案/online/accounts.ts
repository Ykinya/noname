/**
 * 账号、登录状态、玩家资料、后台设置。数据存在一个 SQLite 文件里。
 *
 * 不记录任何访客地址。密码只存 scrypt 摘要，登录凭据只存哈希，数据库泄露也不能直接拿来登录。
 */
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { isAccountKey } from "./account-keys.ts";

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number, options: object) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1 };
const DAY = 86_400_000;
const SESSION_DAYS = 60;
/** 单个账号的资料上限，防止有人拿它当网盘 */
const MAX_PROFILE_BYTES = 512 * 1024;
const MAX_VALUE_BYTES = 64 * 1024;

export class AccountError extends Error {
	readonly status: number;
	constructor(message: string, status = 400) {
		super(message);
		this.status = status;
	}
}

export interface User {
	id: number;
	name: string;
	role: "admin" | "player";
	disabled: boolean;
	createdAt: number;
	lastLogin: number | null;
}

/** 反馈里的一张图：第几张、格式、大小 */
export interface FeedbackImage {
	n: number;
	type: string;
	size: number;
}

/** 后台可以改的设置和默认值 */
export const DEFAULT_SETTINGS = {
	/** invite：凭邀请码注册；open：谁都能注册；closed：只能由管理员创建 */
	registration: "invite" as "invite" | "open" | "closed",
	/** 联机大厅地址，留空就是本站自带的大厅 */
	lobbyUrl: "",
	/** 不再逐台设备询问是否信任大厅。房主发来的代码会直接运行，所以默认不开 */
	trustLobby: false,
	/** 新账号的初始设置 */
	defaultBackground: "planetarian_bg",
	/** 显示在登录页的公告 */
	notice: "",
};
export type Settings = typeof DEFAULT_SETTINGS;

const validate: { [K in keyof Settings]: (value: any) => boolean } = {
	registration: v => ["invite", "open", "closed"].includes(v),
	lobbyUrl: v => typeof v === "string" && (v === "" || (/^wss?:\/\/[^\s"'<>]+$/.test(v) && v.length <= 300)),
	trustLobby: v => typeof v === "boolean",
	defaultBackground: v => typeof v === "string" && /^[\w-]{0,60}$/.test(v),
	notice: v => typeof v === "string" && v.length <= 500,
};

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const cleanName = (name: unknown) => (typeof name === "string" ? name.normalize("NFKC").trim() : "");

export function createAccounts(file: string, { now = Date.now } = {}) {
	const db = new DatabaseSync(file);
	db.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA foreign_keys = ON;
		PRAGMA busy_timeout = 3000;
		CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, folded TEXT NOT NULL UNIQUE, role TEXT NOT NULL, password TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_login INTEGER);
		CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
		CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
		CREATE TABLE IF NOT EXISTS profiles (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (user_id, key)) WITHOUT ROWID;
		CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, uses_left INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS friends (a INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, b INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, accepted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY (a, b));
		CREATE INDEX IF NOT EXISTS friends_b ON friends(b);
		CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, name TEXT NOT NULL, text TEXT NOT NULL, context TEXT NOT NULL, images TEXT NOT NULL DEFAULT '[]', done INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
	`);
	const sql = (text: string) => db.prepare(text);
	const q = {
		byName: sql("SELECT * FROM users WHERE folded = ?"),
		byId: sql("SELECT * FROM users WHERE id = ?"),
		addUser: sql("INSERT INTO users (name, folded, role, password, created_at) VALUES (?, ?, ?, ?, ?)"),
		session: sql("SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ?"),
		addSession: sql("INSERT INTO sessions VALUES (?, ?, ?)"),
		extend: sql("UPDATE sessions SET expires_at = ? WHERE hash = ?"),
		dropSession: sql("DELETE FROM sessions WHERE hash = ?"),
		dropSessions: sql("DELETE FROM sessions WHERE user_id = ? AND hash <> ?"),
		prune: sql("DELETE FROM sessions WHERE expires_at < ?"),
		profile: sql("SELECT key, value FROM profiles WHERE user_id = ?"),
		size: sql("SELECT COALESCE(SUM(LENGTH(CAST(value AS BLOB)) + LENGTH(CAST(key AS BLOB))), 0) AS n FROM profiles WHERE user_id = ?"),
		put: sql("INSERT INTO profiles VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value"),
		remove: sql("DELETE FROM profiles WHERE user_id = ? AND key = ?"),
		setting: sql("SELECT value FROM settings WHERE key = ?"),
		putSetting: sql("INSERT INTO settings VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value"),
		admins: sql("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0 AND id <> ?"),
	};
	const transaction = <T>(body: () => T): T => {
		db.exec("BEGIN IMMEDIATE");
		try {
			const result = body();
			db.exec("COMMIT");
			return result;
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
	};

	/** 只在本机使用的密钥，用来给每个账号推导固定的联机身份 */
	let secret = (q.setting.get("secret") as any)?.value as string | undefined;
	if (!secret) q.putSetting.run("secret", (secret = randomBytes(32).toString("hex")));

	const publicUser = (row: any): User => ({ id: row.id, name: row.name, role: row.role, disabled: !!row.disabled, createdAt: row.created_at, lastLogin: row.last_login });

	// ── 密码 ──
	const checkPassword = (password: unknown): string => {
		if (typeof password !== "string" || password.length < 6 || password.length > 100) throw new AccountError("密码要 6 到 100 位");
		return password;
	};
	const hashPassword = async (password: string) => {
		const salt = randomBytes(16);
		return `${salt.toString("base64")}:${(await derive(password.normalize("NFKC"), salt, 32, SCRYPT)).toString("base64")}`;
	};
	const samePassword = async (password: string, stored: string) => {
		const [salt, expected] = stored.split(":").map(part => Buffer.from(part, "base64"));
		return timingSafeEqual(await derive(password.normalize("NFKC"), salt, 32, SCRYPT), expected);
	};
	/** 账号不存在时也算一遍，不让人从快慢看出有没有这个账号 */
	const decoy = hashPassword(randomBytes(16).toString("hex"));

	// ── 防止试密码：按账号名计数，不涉及地址 ──
	//    核对之前就先记一次、对了再清掉，同时发很多请求也绕不过去
	const failures = new Map<string, { count: number; until: number }>();
	const throttle = (key: string) => {
		const entry = failures.get(key);
		if (entry && entry.until > now()) throw new AccountError(`尝试太频繁，请 ${Math.ceil((entry.until - now()) / 1000)} 秒后再试`, 429);
	};
	const fail = (key: string, free: number) => {
		if (failures.size > 5000) for (const [k, v] of failures) if (v.until < now()) failures.delete(k);
		const count = (failures.get(key)?.count ?? 0) + 1;
		failures.set(key, { count, until: count < free ? 0 : now() + Math.min(15 * 60_000, 5_000 * 2 ** (count - free)) });
	};

	function openSession(userId: number): string {
		const token = randomBytes(32).toString("base64url");
		q.prune.run(now());
		q.addSession.run(hashToken(token), userId, now() + SESSION_DAYS * DAY);
		sql("UPDATE users SET last_login = ? WHERE id = ?").run(now(), userId);
		return token;
	}

	async function createUser(name: unknown, password: unknown, role: User["role"] = "player"): Promise<User> {
		const clean = cleanName(name);
		if (!/^[\p{L}\p{N}_-]{2,16}$/u.test(clean)) throw new AccountError("账号名要 2 到 16 位，只能用文字、数字、下划线和横线");
		const hash = await hashPassword(checkPassword(password));
		if (q.byName.get(clean.toLowerCase())) throw new AccountError("这个账号名已经有人用了", 409);
		const { lastInsertRowid } = q.addUser.run(clean, clean.toLowerCase(), role, hash, now());
		const id = Number(lastInsertRowid);
		resetProfile(id);
		return publicUser(q.byId.get(id));
	}

	async function login(name: unknown, password: unknown): Promise<{ user: User; token: string }> {
		const key = cleanName(name).toLowerCase().slice(0, 40);
		throttle(key);
		fail(key, 5);
		const row = q.byName.get(key) as any;
		const right = await samePassword(typeof password === "string" ? password.slice(0, 200) : "", row?.password ?? (await decoy));
		if (!row || !right) throw new AccountError("账号或密码不对", 401);
		failures.delete(key);
		if (row.disabled) throw new AccountError("这个账号已被停用，请联系管理员", 403);
		return { user: publicUser(row), token: openSession(row.id) };
	}

	async function register(name: unknown, password: unknown, invite: unknown): Promise<{ user: User; token: string }> {
		const mode = settings().registration;
		if (mode === "closed") throw new AccountError("现在不开放注册，请联系管理员", 403);
		const code = typeof invite === "string" ? invite.trim().toUpperCase() : "";
		if (mode === "invite") {
			throttle("#invite");
			if (!(sql("SELECT uses_left FROM invites WHERE code = ? AND uses_left > 0").get(code) as any)) {
				fail("#invite", 10);
				throw new AccountError("邀请码不对，或已经用完", 403);
			}
		}
		const user = await createUser(name, password);
		// 建好账号再扣次数；同时有人用掉最后一次，就撤销这个账号
		if (mode === "invite" && !sql("UPDATE invites SET uses_left = uses_left - 1 WHERE code = ? AND uses_left > 0").run(code).changes) {
			sql("DELETE FROM users WHERE id = ?").run(user.id);
			throw new AccountError("邀请码已经用完", 403);
		}
		return { user, token: openSession(user.id) };
	}

	function authenticate(token: string | undefined): User | null {
		if (!token || token.length > 100) return null;
		const hash = hashToken(token), row = q.session.get(hash) as any;
		if (!row || row.expires_at < now() || row.disabled) return null;
		// 常来的人不用重新登录
		if (row.expires_at < now() + (SESSION_DAYS - 7) * DAY) q.extend.run(now() + SESSION_DAYS * DAY, hash);
		return publicUser(row);
	}

	async function changePassword(userId: number, current: unknown, next: unknown, token?: string) {
		const row = q.byId.get(userId) as any, key = `#change:${userId}`;
		throttle(key);
		fail(key, 5);
		if (!(await samePassword(typeof current === "string" ? current.slice(0, 200) : "", row.password))) throw new AccountError("原来的密码不对", 403);
		failures.delete(key);
		await setPassword(userId, next, token);
	}
	/** 改密码后其他设备都要重新登录 */
	async function setPassword(userId: number, next: unknown, keepToken = "") {
		sql("UPDATE users SET password = ? WHERE id = ?").run(await hashPassword(checkPassword(next)), userId);
		q.dropSessions.run(userId, keepToken && hashToken(keepToken));
	}

	// ── 玩家资料 ──
	function profile(userId: number): Record<string, unknown> {
		return Object.fromEntries((q.profile.all(userId) as any[]).map(({ key, value }) => [key, JSON.parse(value)]));
	}
	/** 值为 undefined / null 表示删除。跟设备有关的键悄悄忽略 */
	function saveProfile(userId: number, changes: Record<string, unknown>): number {
		if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new AccountError("资料格式不对");
		return transaction(() => {
			let saved = 0;
			for (const [key, value] of Object.entries(changes)) {
				if (!isAccountKey(key)) continue;
				if (value === undefined || value === null) q.remove.run(userId, key);
				else {
					const text = JSON.stringify(value);
					if (Buffer.byteLength(text) > MAX_VALUE_BYTES) continue;
					q.put.run(userId, key, text);
				}
				saved++;
			}
			if ((q.size.get(userId) as any).n > MAX_PROFILE_BYTES) throw new AccountError("保存的设置太多了", 413);
			return saved;
		});
	}

	/** 玩家重置了游戏：回到新账号的样子 */
	function resetProfile(userId: number) {
		const { name } = q.byId.get(userId) as any;
		sql("DELETE FROM profiles WHERE user_id = ?").run(userId);
		saveProfile(userId, { connect_nickname: name.slice(0, 12), image_background: settings().defaultBackground || "default" });
	}

	// ── 好友：a 向 b 申请，b 同意后 accepted 为 1 ──
	const MAX_FRIENDS = 200, MAX_REQUESTS = 30;
	const publicProfile = (id: number) => {
		const row = q.byId.get(id) as any, value = (key: string) => {
			const saved = sql("SELECT value FROM profiles WHERE user_id = ? AND key = ?").get(id, key) as any;
			return saved ? JSON.parse(saved.value) : undefined;
		};
		const nickname = value("connect_nickname"), avatar = value("connect_avatar");
		return { id, name: row.name as string, nickname: typeof nickname === "string" && nickname ? nickname.slice(0, 12) : (row.name as string), avatar: typeof avatar === "string" ? avatar.slice(0, 100) : "caocao" };
	};
	function friends(userId: number) {
		const rows = sql("SELECT f.a, f.b, f.accepted FROM friends f JOIN users u ON u.id = CASE WHEN f.a = ? THEN f.b ELSE f.a END WHERE (f.a = ? OR f.b = ?) AND u.disabled = 0 ORDER BY f.created_at").all(userId, userId, userId) as any[];
		const pick = (test: (r: any) => boolean) => rows.filter(test).map(r => publicProfile(r.a === userId ? r.b : r.a));
		return { friends: pick(r => r.accepted), incoming: pick(r => !r.accepted && r.b === userId), outgoing: pick(r => !r.accepted && r.a === userId) };
	}
	const link = (x: number, y: number) => sql("SELECT * FROM friends WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)").get(x, y, y, x) as any;
	const areFriends = (x: number, y: number): boolean => !!link(x, y)?.accepted;
	/** 返回对方的编号 */
	function addFriend(userId: number, name: unknown): number {
		const key = `#friend:${userId}`;
		throttle(key);
		const other = q.byName.get(cleanName(name).toLowerCase()) as any;
		if (!other || other.disabled) {
			// 防止有人拿它一个个试出有哪些账号
			fail(key, 10);
			throw new AccountError("没有这个账号，请核对账号名（不是昵称）", 404);
		}
		if (other.id === userId) throw new AccountError("不能加自己");
		const existing = link(userId, other.id);
		if (existing?.accepted) throw new AccountError("你们已经是好友了", 409);
		if (existing?.a === userId) throw new AccountError("已经申请过了，等对方同意", 409);
		// 对方先申请过：直接成为好友
		if (existing) return acceptFriend(userId, other.id), other.id;
		const mine = friends(userId);
		if (mine.friends.length >= MAX_FRIENDS) throw new AccountError("好友太多了", 409);
		if (mine.outgoing.length >= MAX_REQUESTS) throw new AccountError("还有很多申请没有回应，先等一等", 409);
		if (friends(other.id).incoming.length >= MAX_REQUESTS * 3) throw new AccountError("对方的申请太多了，请稍后再试", 409);
		sql("INSERT INTO friends VALUES (?, ?, 0, ?)").run(userId, other.id, now());
		return other.id;
	}
	function acceptFriend(userId: number, from: number) {
		if (friends(userId).friends.length >= MAX_FRIENDS) throw new AccountError("好友太多了", 409);
		if (!sql("UPDATE friends SET accepted = 1 WHERE a = ? AND b = ? AND accepted = 0").run(from, userId).changes) throw new AccountError("这个申请已经不在了", 404);
	}
	/** 删除好友、拒绝申请、撤回申请都是它 */
	const removeFriend = (userId: number, other: number) => void sql("DELETE FROM friends WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)").run(userId, other, other, userId);

	// ── 问题反馈：文字在库里，图片是单独的文件（accounts-http.ts） ──
	const MAX_FEEDBACK_TEXT = 10_000, FEEDBACK_PER_DAY = 30, MAX_FEEDBACK_BYTES = 1024 ** 3;
	const publicFeedback = (r: any) => ({ id: r.id as number, userId: r.user_id as number | null, name: r.name as string, text: r.text as string, context: JSON.parse(r.context) as Record<string, string>, images: JSON.parse(r.images) as FeedbackImage[], done: !!r.done, createdAt: r.created_at as number });
	const feedback = () => (sql("SELECT * FROM feedback ORDER BY done, id DESC LIMIT 300").all() as any[]).map(publicFeedback);
	const feedbackById = (id: number) => {
		const row = sql("SELECT * FROM feedback WHERE id = ?").get(id);
		return row ? publicFeedback(row) : null;
	};
	const feedbackBytes = () => (sql("SELECT images FROM feedback").all() as any[]).flatMap(r => JSON.parse(r.images) as FeedbackImage[]).reduce((sum, i) => sum + i.size, 0);
	function addFeedback(user: User, text: unknown, context: unknown): number {
		if (typeof text !== "string" || text.length > MAX_FEEDBACK_TEXT) throw new AccountError(`文字最多 ${MAX_FEEDBACK_TEXT} 个`, 413);
		if ((sql("SELECT COUNT(*) AS n FROM feedback WHERE user_id = ? AND created_at > ?").get(user.id, now() - DAY) as any).n >= FEEDBACK_PER_DAY) throw new AccountError("今天提交得太多了，请明天再来", 429);
		if (feedbackBytes() >= MAX_FEEDBACK_BYTES) throw new AccountError("反馈存满了，请告诉管理员清理", 507);
		const kept = Object.fromEntries(Object.entries(context && typeof context === "object" ? context : {}).slice(0, 12).filter(([, v]) => v !== "" && v != null).map(([k, v]) => [k.slice(0, 20), String(v).slice(0, 2200)]));
		return Number(sql("INSERT INTO feedback (user_id, name, text, context, created_at) VALUES (?, ?, ?, ?, ?)").run(user.id, user.name, text.trim(), JSON.stringify(kept), now()).lastInsertRowid);
	}
	function addFeedbackImage(id: number, image: FeedbackImage) {
		const images = [...(feedbackById(id)?.images ?? []).filter(i => i.n !== image.n), image].sort((a, b) => a.n - b.n);
		sql("UPDATE feedback SET images = ? WHERE id = ?").run(JSON.stringify(images), id);
	}
	const markFeedback = (id: number, done: boolean) => void sql("UPDATE feedback SET done = ? WHERE id = ?").run(done ? 1 : 0, id);
	const deleteFeedback = (id: number) => void sql("DELETE FROM feedback WHERE id = ?").run(id);

	// ── 后台 ──
	function settings(): Settings {
		const result: any = { ...DEFAULT_SETTINGS };
		for (const key of Object.keys(DEFAULT_SETTINGS)) {
			const row = q.setting.get(key) as any;
			if (row) result[key] = JSON.parse(row.value);
		}
		return result;
	}
	function saveSettings(changes: Partial<Settings>): Settings {
		for (const [key, value] of Object.entries(changes ?? {})) {
			if (!Object.hasOwn(validate, key) || !validate[key as keyof Settings](value)) throw new AccountError(key === "lobbyUrl" ? "大厅地址要以 ws:// 或 wss:// 开头" : `设置不对：${key}`);
		}
		transaction(() => Object.entries(changes).forEach(([key, value]) => q.putSetting.run(key, JSON.stringify(value))));
		return settings();
	}
	const users = () => (sql("SELECT * FROM users ORDER BY role, folded").all() as any[]).map(publicUser);
	function requireOtherAdmin(id: number) {
		const row = q.byId.get(id) as any;
		if (!row) throw new AccountError("没有这个账号", 404);
		if (row.role === "admin" && !(q.admins.get(id) as any).n) throw new AccountError("这是唯一的管理员，不能停用、删除或降级", 409);
	}
	function updateUser(id: number, { role, disabled }: { role?: unknown; disabled?: unknown }): User {
		if (!q.byId.get(id)) throw new AccountError("没有这个账号", 404);
		if (role === "player" || disabled === true) requireOtherAdmin(id);
		if (role === "admin" || role === "player") sql("UPDATE users SET role = ? WHERE id = ?").run(role, id);
		if (typeof disabled === "boolean") {
			sql("UPDATE users SET disabled = ? WHERE id = ?").run(disabled ? 1 : 0, id);
			if (disabled) q.dropSessions.run(id, "");
		}
		return publicUser(q.byId.get(id));
	}
	function deleteUser(id: number) {
		requireOtherAdmin(id);
		sql("DELETE FROM users WHERE id = ?").run(id);
	}
	const invites = () => (sql("SELECT * FROM invites ORDER BY created_at DESC, rowid DESC").all() as any[]).map(r => ({ code: r.code, usesLeft: r.uses_left, note: r.note, createdAt: r.created_at }));
	function createInvite(uses: unknown, note: unknown) {
		if (!Number.isInteger(uses) || (uses as number) < 1 || (uses as number) > 1000) throw new AccountError("可用次数要在 1 到 1000 之间");
		// 去掉容易看错的字符
		const letters = "ABCDEFGHJKMNPQRSTUVWXYZ23456789", code = Array.from(randomBytes(8), b => letters[b % letters.length]).join("");
		sql("INSERT INTO invites VALUES (?, ?, ?, ?)").run(code, uses as number, typeof note === "string" ? note.slice(0, 60) : "", now());
		return invites();
	}
	function deleteInvite(code: unknown) {
		sql("DELETE FROM invites WHERE code = ?").run(String(code));
		return invites();
	}

	return {
		createUser, login, register, authenticate, changePassword, setPassword,
		logout: (token: string) => void q.dropSession.run(hashToken(token)),
		/** 联机身份：同一账号在任何设备上都一样，别人推不出来 */
		onlineKey: (userId: number) => createHmac("sha256", secret!).update(`online:${userId}`).digest("base64url"),
		profile, saveProfile, resetProfile, publicProfile, friends, areFriends, addFriend, acceptFriend, removeFriend, settings, saveSettings, users, updateUser, deleteUser, invites, createInvite, deleteInvite,
		feedback, feedbackById, feedbackBytes, addFeedback, addFeedbackImage, markFeedback, deleteFeedback,
		findUser: (name: string) => {
			const row = q.byName.get(cleanName(name).toLowerCase());
			return row ? publicUser(row) : null;
		},
		hasAdmin: () => !!(q.admins.get(0) as any).n,
		close: () => db.close(),
	};
}
export type Accounts = ReturnType<typeof createAccounts>;
