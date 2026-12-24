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

/** 后台可以改的设置和默认值 */
export const DEFAULT_SETTINGS = {
	/** invite：凭邀请码注册；open：谁都能注册；closed：只能由管理员创建 */
	registration: "invite" as "invite" | "open" | "closed",
	/** 联机大厅地址，留空就是本站自带的大厅 */
	lobbyUrl: "",
	/** 登录后直接进联机大厅 */
	autoLobby: true,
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
	autoLobby: v => typeof v === "boolean",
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
		profile, saveProfile, resetProfile, settings, saveSettings, users, updateUser, deleteUser, invites, createInvite, deleteInvite,
		findUser: (name: string) => {
			const row = q.byName.get(cleanName(name).toLowerCase());
			return row ? publicUser(row) : null;
		},
		hasAdmin: () => !!(q.admins.get(0) as any).n,
		close: () => db.close(),
	};
}
export type Accounts = ReturnType<typeof createAccounts>;
