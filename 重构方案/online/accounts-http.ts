/** 账号的网页接口。由文件服务挂载：处理了就返回 true */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { AccountError, type Accounts, type User } from "./accounts.ts";

const COOKIE = "noname_session";
const MAX_BODY = 1024 * 1024;
const MAX_IMAGE = 20 * 1024 * 1024, MAX_IMAGES = 9;
/** 磁盘剩得不多时不再收图片，先保证游戏能运行 */
const KEEP_FREE = 600 * 1024 * 1024;
/** 只看内容开头认图片，不信浏览器报的类型 */
const imageType = (head: Buffer): string | null =>
	head.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ? "image/png" : head.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")) ? "image/jpeg" : /^GIF8[79]a/.test(head.toString("latin1")) ? "image/gif" : head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP" ? "image/webp" : null;
/** 后台凭据的有效期。只放在后台页面自己的内存里，不是 Cookie：牌局页面会运行房主发来的代码，不能让它借用管理员身份 */
const ADMIN_MS = 30 * 60_000;
/** 不登录也能打开的：登录页的样式，和只给本机看的健康检查 */
const OPEN = /^\/(healthz|online\/theme\.css|online\/art\/[\w-]+\.svg)$/;

export interface AccountsHttpOptions {
	/** 本站自带大厅的路径 */
	lobbyPath: string;
	/** 后台首页显示的运行情况 */
	status?: () => Promise<unknown>;
	/** 问题反馈的图片放在哪儿；不给就不收图片 */
	feedbackDir?: string;
}

const readCookie = (req: IncomingMessage) => req.headers.cookie?.match(/(?:^|;\s*)noname_session=([\w-]+)/)?.[1];

export function createAccountsHttp(accounts: Accounts, { lobbyPath, status, feedbackDir }: AccountsHttpOptions) {
	const adminTokens = new Map<string, { userId: number; until: number }>();
	const page = (name: string) => fs.readFileSync(path.join(import.meta.dirname, "pages", name));

	const send = (res: ServerResponse, code: number, body: unknown, headers: Record<string, string | string[]> = {}) =>
		void res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }).end(JSON.stringify(body));
	const html = (res: ServerResponse, name: string) =>
		void res
			.writeHead(200, {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
				// 登录页和后台不允许被别的网站嵌进框架里骗点击
				"X-Frame-Options": "DENY",
				"Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; form-action 'self'",
			})
			.end(page(name));

	const cookie = (req: IncomingMessage, token: string, maxAge: number) => `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`;

	const readBody = async (req: IncomingMessage): Promise<any> => {
		// 别的网站发不出这个请求头，加上 SameSite，挡住跨站伪造
		if (req.headers["x-noname"] !== "1") throw new AccountError("请求来源不对", 403);
		let text = "";
		req.setEncoding("utf8");
		for await (const chunk of req) if ((text += chunk).length > MAX_BODY) throw new AccountError("内容太大", 413);
		try {
			const body = JSON.parse(text || "{}");
			if (body && typeof body === "object" && !Array.isArray(body)) return body;
		} catch {}
		throw new AccountError("请求格式不对");
	};

	const requireUser = (req: IncomingMessage): User => {
		const user = accounts.authenticate(readCookie(req));
		if (!user) throw new AccountError("请先登录", 401);
		return user;
	};
	const requireAdmin = (req: IncomingMessage): User => {
		const user = requireUser(req), entry = adminTokens.get(String(req.headers["x-admin-token"] ?? ""));
		if (user.role !== "admin") throw new AccountError("需要管理员账号", 403);
		if (!entry || entry.userId !== user.id || entry.until < Date.now()) throw new AccountError("请重新输入密码进入后台", 401);
		entry.until = Date.now() + ADMIN_MS;
		return user;
	};

	// ── 在线状态：好友面板开着的长连接。只在内存里，重启就没了 ──
	const streams = new Map<number, { where: string; open: Set<ServerResponse> }>();
	const invited = new Map<string, number>();
	const push = (userId: number, event: string, data: unknown) => {
		for (const res of streams.get(userId)?.open ?? []) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	};
	const friendList = (userId: number) => {
		const { friends, incoming, outgoing } = accounts.friends(userId);
		// 只有好友之间看得到在不在线
		const hide = (list: typeof friends) => list.map(f => ({ ...f, online: false, where: "" }));
		return { friends: friends.map(f => ({ ...f, online: streams.has(f.id), where: streams.get(f.id)?.where ?? "" })), incoming: hide(incoming), outgoing: hide(outgoing) };
	};
	const refresh = (...ids: number[]) => {
		for (const id of ids) if (streams.has(id)) push(id, "friends", friendList(id));
	};
	const tellFriends = (userId: number) => refresh(...accounts.friends(userId).friends.map(f => f.id));
	// 有的代理会断开长时间没有数据的连接
	const beat = setInterval(() => {
		for (const { open } of streams.values()) for (const res of open) res.write(": \n\n");
	}, 25_000);
	beat.unref();

	const overview = async () => ({ users: accounts.users(), invites: accounts.invites(), settings: accounts.settings(), defaultLobby: lobbyPath, feedback: accounts.feedback(), status: (await status?.().catch(() => null)) ?? null });

	/** 没登录：打开网页就去登录页，其他请求直接拒绝 */
	const refuse = (req: IncomingMessage, res: ServerResponse) => {
		if (!/text\/html/.test(req.headers.accept ?? "")) return send(res, 401, { error: "请先登录" });
		res.writeHead(302, { Location: "/login", "Cache-Control": "no-store" }).end();
	};

	type Handler = (req: IncomingMessage, res: ServerResponse, url: URL) => unknown;
	const routes: Record<string, Handler> = {
		"GET /login": (_req, res) => html(res, "login.html"),
		/** 脚本还没加载好就提交表单时会到这里：不读内容，回到原来的页面 */
		"POST /login": (_req, res) => void res.writeHead(303, { Location: "/login", "Cache-Control": "no-store" }).end(),
		"POST /admin": (_req, res) => void res.writeHead(303, { Location: "/admin", "Cache-Control": "no-store" }).end(),
		"GET /admin": (req, res) => {
			const user = accounts.authenticate(readCookie(req));
			if (user?.role === "admin") return html(res, "admin.html");
			res.writeHead(302, { Location: user ? "/" : "/login?next=/admin", "Cache-Control": "no-store" }).end();
		},

		/** 入口在放行每个请求前先问这里 */
		"GET /account/check": (req, res) => {
			if (accounts.authenticate(readCookie(req))) res.writeHead(204, { "Cache-Control": "no-store" }).end();
			else refuse(req, res);
		},
		/** 登录页需要知道的 */
		"GET /account/info": (_req, res) => {
			const { registration, notice } = accounts.settings();
			send(res, 200, { registration, notice, ready: accounts.hasAdmin() });
		},
		"POST /account/login": async (req, res) => {
			const { name, password } = await readBody(req), { user, token } = await accounts.login(name, password);
			send(res, 200, { user }, { "Set-Cookie": cookie(req, token, 60 * 86_400) });
		},
		"POST /account/register": async (req, res) => {
			const { name, password, invite } = await readBody(req), { user, token } = await accounts.register(name, password, invite);
			send(res, 200, { user }, { "Set-Cookie": cookie(req, token, 60 * 86_400) });
		},
		"POST /account/logout": async (req, res) => {
			await readBody(req);
			const token = readCookie(req);
			if (token) accounts.logout(token);
			send(res, 200, {}, { "Set-Cookie": cookie(req, "", 0) });
		},
		/** 进游戏前一次取齐：身份、资料、大厅 */
		"GET /account/start": (req, res) => {
			const user = requireUser(req), { lobbyUrl, trustLobby } = accounts.settings();
			send(res, 200, { user, onlineKey: accounts.onlineKey(user.id), profile: accounts.profile(user.id), lobbyUrl, lobbyPath, trustLobby });
		},
		/** 联机网关用来核对身份 */
		"GET /account/whoami": (req, res) => {
			const user = requireUser(req);
			send(res, 200, { id: user.id, name: user.name, role: user.role, onlineKey: accounts.onlineKey(user.id) });
		},
		"PATCH /account/profile": async (req, res) => {
			const user = requireUser(req), { changes, reset } = await readBody(req);
			if (reset === true) accounts.resetProfile(user.id);
			send(res, 200, { saved: changes ? accounts.saveProfile(user.id, changes) : 0 });
		},
		"GET /account/events": (req, res) => {
			const { id } = requireUser(req), entry = streams.get(id) ?? { where: "在线", open: new Set<ServerResponse>() };
			// 同一账号开很多页面时，只留最近的几个
			if (entry.open.size >= 6) [...entry.open][0].end();
			res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
			const first = !streams.has(id);
			entry.open.add(res);
			streams.set(id, entry);
			res.write(`retry: 3000\nevent: friends\ndata: ${JSON.stringify(friendList(id))}\n\n`);
			if (first) tellFriends(id);
			res.on("close", () => {
				entry.open.delete(res);
				// 换页面时会断开又连上，等一会儿再当作离线
				if (!entry.open.size) setTimeout(() => !entry.open.size && streams.get(id) === entry && (streams.delete(id), tellFriends(id)), 4_000).unref();
			});
		},
		"POST /account/where": async (req, res) => {
			const { id } = requireUser(req), { where } = await readBody(req), entry = streams.get(id);
			if (entry && typeof where === "string" && entry.where !== where.slice(0, 12)) {
				entry.where = where.slice(0, 12);
				tellFriends(id);
			}
			send(res, 200, {});
		},
		"POST /account/friends": async (req, res) => {
			const { id } = requireUser(req), { add, accept, remove } = await readBody(req);
			let other = Number(accept ?? remove);
			if (add !== undefined) other = accounts.addFriend(id, add);
			else if (accept !== undefined) accounts.acceptFriend(id, other);
			else if (remove !== undefined) accounts.removeFriend(id, other);
			refresh(other);
			send(res, 200, friendList(id));
		},
		"POST /account/invite": async (req, res) => {
			const { id } = requireUser(req), { to, room } = await readBody(req), other = Number(to), pair = `${id}:${other}`;
			if (typeof room !== "string" || !/^\d{1,20}$/.test(room)) throw new AccountError("房间号不对");
			if (!accounts.areFriends(id, other)) throw new AccountError("只能邀请好友", 403);
			if (!streams.has(other)) throw new AccountError("对方不在线", 409);
			if (Date.now() - (invited.get(pair) ?? 0) < 5_000) throw new AccountError("刚刚邀请过了，等一会儿再试", 429);
			if (invited.size > 2000) invited.clear();
			invited.set(pair, Date.now());
			push(other, "invite", { from: accounts.publicProfile(id), room });
			send(res, 200, {});
		},
		"POST /account/password": async (req, res) => {
			const user = requireUser(req), { current, next } = await readBody(req);
			await accounts.changePassword(user.id, current, next, readCookie(req));
			send(res, 200, {});
		},

		// ── 问题反馈：先交文字拿到编号，再一张张传图 ──
		"POST /account/feedback": async (req, res) => {
			const user = requireUser(req), { text, context } = await readBody(req);
			send(res, 200, { id: accounts.addFeedback(user, text, context) });
		},
		"PUT /account/feedback/image": async (req, res, url) => {
			const user = requireUser(req), id = Number(url.searchParams.get("id")), n = Number(url.searchParams.get("n")), entry = accounts.feedbackById(id);
			if (req.headers["x-noname"] !== "1") throw new AccountError("请求来源不对", 403);
			if (!feedbackDir) throw new AccountError("这个网站没有打开图片反馈", 404);
			if (!entry || entry.userId !== user.id || Date.now() - entry.createdAt > 30 * 60_000) throw new AccountError("这条反馈已经不能再加图片", 404);
			if (!Number.isInteger(n) || n < 0 || n >= MAX_IMAGES) throw new AccountError(`最多 ${MAX_IMAGES} 张图片`);
			if (Number(req.headers["content-length"] ?? 0) > MAX_IMAGE) throw new AccountError("图片太大", 413);
			const folder = path.join(feedbackDir, String(id)), file = path.join(folder, String(n)), part = `${file}.${randomBytes(4).toString("hex")}.part`;
			await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 });
			const { bavail, bsize } = await fs.promises.statfs(folder);
			if (bavail * bsize < KEEP_FREE) throw new AccountError("服务器空间不足，暂时不能传图片，文字已经收到", 507);
			const out = fs.createWriteStream(part, { mode: 0o600 });
			try {
				let size = 0, head = Buffer.alloc(0);
				for await (const chunk of req) {
					if ((size += chunk.length) > MAX_IMAGE) throw new AccountError("图片太大", 413);
					if (head.length < 12) head = Buffer.concat([head, chunk]).subarray(0, 12);
					if (!out.write(chunk)) await once(out, "drain");
				}
				const type = imageType(head);
				if (!type) throw new AccountError("只收 PNG、JPG、WebP、GIF 图片", 415);
				out.end();
				await once(out, "close");
				await fs.promises.rename(part, file);
				accounts.addFeedbackImage(id, { n, type, size });
			} catch (error) {
				out.destroy();
				await fs.promises.rm(part, { force: true });
				throw error;
			}
			send(res, 200, {});
		},

		// ── 后台 ──
		"GET /account/admin/feedback/image": async (req, res, url) => {
			requireAdmin(req);
			const id = Number(url.searchParams.get("id")), image = accounts.feedbackById(id)?.images.find(i => i.n === Number(url.searchParams.get("n")));
			if (!image || !feedbackDir) throw new AccountError("没有这张图片", 404);
			const stream = fs.createReadStream(path.join(feedbackDir, String(id), String(image.n)));
			await once(stream, "open").catch(() => {
				throw new AccountError("没有这张图片", 404);
			});
			res.writeHead(200, { "Content-Type": image.type, "Content-Length": image.size, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": "attachment" });
			stream.on("error", () => res.destroy()).pipe(res);
		},
		"POST /account/admin/feedback": async (req, res) => {
			requireAdmin(req);
			const { id, done, remove } = await readBody(req), entry = accounts.feedbackById(Number(id));
			if (!entry) throw new AccountError("没有这条反馈", 404);
			if (remove === true) {
				accounts.deleteFeedback(entry.id);
				if (feedbackDir) await fs.promises.rm(path.join(feedbackDir, String(entry.id)), { recursive: true, force: true });
			} else accounts.markFeedback(entry.id, done === true);
			send(res, 200, await overview());
		},
		"POST /account/admin/enter": async (req, res) => {
			const user = requireUser(req), { password } = await readBody(req);
			if (user.role !== "admin") throw new AccountError("需要管理员账号", 403);
			const { token } = await accounts.login(user.name, password);
			accounts.logout(token); // 只借登录来核对密码
			for (const [key, entry] of adminTokens) if (entry.until < Date.now()) adminTokens.delete(key);
			const admin = randomBytes(24).toString("base64url");
			adminTokens.set(admin, { userId: user.id, until: Date.now() + ADMIN_MS });
			send(res, 200, { token: admin, ...(await overview()) });
		},
		"GET /account/admin/overview": async (req, res) => {
			requireAdmin(req);
			send(res, 200, await overview());
		},
		"POST /account/admin/settings": async (req, res) => {
			requireAdmin(req);
			accounts.saveSettings(await readBody(req));
			send(res, 200, await overview());
		},
		"POST /account/admin/create": async (req, res) => {
			requireAdmin(req);
			const { name, password, role } = await readBody(req);
			await accounts.createUser(name, password, role === "admin" ? "admin" : "player");
			send(res, 200, await overview());
		},
		"POST /account/admin/update": async (req, res) => {
			requireAdmin(req);
			const { id, role, disabled, password } = await readBody(req);
			if (password !== undefined) await accounts.setPassword(Number(id), password);
			accounts.updateUser(Number(id), { role, disabled });
			send(res, 200, await overview());
		},
		"POST /account/admin/delete": async (req, res) => {
			requireAdmin(req);
			accounts.deleteUser(Number((await readBody(req)).id));
			send(res, 200, await overview());
		},
		"POST /account/admin/invite": async (req, res) => {
			requireAdmin(req);
			const { uses, note, remove } = await readBody(req);
			remove ? accounts.deleteInvite(remove) : accounts.createInvite(uses, note);
			send(res, 200, await overview());
		},
	};

	/** 处理了（包括因为没登录而拒绝）就返回 true */
	return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
		const handler = routes[`${req.method} ${url.pathname}`];
		if (!handler) {
			if (url.pathname.startsWith("/account/")) return send(res, 404, { error: "没有这个接口" }), true;
			if (OPEN.test(url.pathname) || accounts.authenticate(readCookie(req))) return false;
			return refuse(req, res), true;
		}
		try {
			await handler(req, res, url);
		} catch (error) {
			if (res.headersSent) return true;
			if (error instanceof AccountError) send(res, error.status, { error: error.message });
			else {
				console.error("账号接口出错：", (error as Error).message);
				send(res, 500, { error: "服务器出错了，请稍后再试" });
			}
		}
		return true;
	};
}
