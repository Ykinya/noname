// 安装向导，在镜像里运行：问几个问题，从官方发布页下载图片、音频、字体，写好 docker-compose.yml 和 .env。
//   docker run --rm -it --user 0 -v "${PWD}:/install" 镜像 setup
// 不想回答问题时：setup --yes [--domain game.example.com] [--port 80] [--accounts yes] [--password 密码] [--skip-media]
// 已经下载好的 noname.full.zip 放在安装目录里就会直接使用。可以反复运行，做过的会跳过。
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { promisify } from "node:util";
import zlib from "node:zlib";

/** 素材来源。版本要和镜像里的代码一致，所以固定下来并核对内容 */
const SOURCES = [
	{
		name: "无名杀 1.11.6.2 官方完整包",
		file: "noname.full.zip",
		url: "https://github.com/libnoname/noname/releases/download/v1.11.6.2/noname.full.zip",
		megabytes: 1160,
		sha256: "695dbac559aa07da0f57b554cd7dfb81d8ad55fc544daefc9cbf16d49927dd04",
		target: "",
	},
	{
		name: "十周年 UI 1.5.2（作者仓库）",
		file: "decadeUI.zip",
		url: "https://codeload.github.com/zziyoo/decadeUI/zip/102ed5b628ba3d46f12c9e021125d3ecfe9274cc",
		megabytes: 103,
		// GitHub 会重新打包，压缩包本身的校验值不固定，所以核对里面的文件
		contents: "de03b52cd24f72980207d18745d3d21e23f1f0478fa8eaa371e18a8d3ca51825",
		strip: 1,
		target: "extension/十周年UI",
	},
];
/** 与 release.mjs 一致：镜像里没有的就是这些 */
const MEDIA = /\.(png|jpe?g|gif|webp|ico|mp3|wav|ogg|mp4|woff2?|ttf)$/i;

const root = process.env.INSTALL_DIR ?? "/install";
const templates = process.env.TEMPLATE_DIR ?? "/srv/app/deploy";
// 仅供测试：改从本机下载，并使用测试用的小压缩包
if (process.env.SETUP_TEST) for (const [i, change] of JSON.parse(process.env.SETUP_TEST).entries()) Object.assign(SOURCES[i], change);

const argv = process.argv.slice(2);
const option = name => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : undefined);
const automatic = argv.includes("--yes");
class Stop extends Error {}
const stop = text => {
	throw new Stop(text);
};
const say = text => console.log(text);

let prompt;
async function ask(question, name, check, fallback) {
	const given = option(name);
	if (given !== undefined || automatic) {
		const value = given ?? fallback, wrong = check(value);
		if (wrong) stop(`--${name}：${wrong}`);
		return value;
	}
	prompt ??= readline.createInterface({ input: process.stdin, output: process.stdout });
	for (;;) {
		const value = (await prompt.question(question)).trim() || fallback, wrong = check(value);
		if (!wrong) return value;
		say(`  ${wrong}`);
	}
}

// ── 下载：断了会接着下 ──
async function download(source, file) {
	const part = file + ".part";
	for (let failures = 0, best = 0; ; ) {
		const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
		try {
			const response = await fetch(source.url, { headers: { "User-Agent": "noname-setup", ...(have && { Range: `bytes=${have}-` }) }, signal: AbortSignal.timeout(6 * 3600_000) });
			if (response.status === 416) break; // 已经完整
			if (!response.ok) throw new Error(`服务器返回 ${response.status}`);
			const resumed = response.status === 206, out = fs.openSync(part, resumed ? "a" : "w");
			let size = resumed ? have : 0, shown = 0;
			const total = Number(response.headers.get("content-length")) + size || source.megabytes * 1024 * 1024;
			try {
				for await (const chunk of response.body) {
					fs.writeSync(out, chunk);
					size += chunk.length;
					// 比以前下得更多才算有进展。有的网站不支持接着下，每次都从头来，不能因此一直重试
					if (size > best) (best = size), (failures = 0);
					if (Date.now() - shown > (process.stdout.isTTY ? 500 : 15_000)) {
						shown = Date.now();
						const text = `  已下载 ${(size / 1048576).toFixed(0)} / ${(total / 1048576).toFixed(0)} MB`;
						process.stdout.isTTY ? process.stdout.write(`\r${text}   `) : say(text);
					}
				}
			} finally {
				fs.closeSync(out);
				if (process.stdout.isTTY) process.stdout.write("\n");
			}
			break;
		} catch (e) {
			if (++failures > 8) stop(`下载失败：${e.cause?.code ?? e.message}\n可以自己下载 ${source.url}\n存成 ${source.file} 放进安装目录，再运行一次`);
			say(`  连接断了，${failures * 2} 秒后接着下（${e.cause?.code ?? e.message}）`);
			await new Promise(r => setTimeout(r, process.env.SETUP_TEST ? 5 : failures * 2000));
		}
	}
	fs.renameSync(part, file);
}

// ── 解压：只取素材 ──
const inflate = promisify(zlib.inflateRaw);
function readZip(file) {
	const fd = fs.openSync(file, "r"), size = fs.fstatSync(fd).size;
	const read = (position, length) => {
		const buffer = Buffer.alloc(length);
		if (fs.readSync(fd, buffer, 0, length, position) !== length) stop(`${path.basename(file)} 不完整`);
		return buffer;
	};
	const tail = read(Math.max(0, size - 65557), Math.min(size, 65557)), end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
	if (end < 0) stop(`${path.basename(file)} 不是完整的 zip`);
	const count = tail.readUInt16LE(end + 10), directory = read(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12)), entries = [];
	for (let i = 0, at = 0; i < count; i++) {
		if (directory.readUInt32LE(at) !== 0x02014b50) stop(`${path.basename(file)} 的目录损坏`);
		const [nameLength, extra, comment] = [28, 30, 32].map(o => directory.readUInt16LE(at + o));
		entries.push({ name: directory.toString("utf8", at + 46, at + 46 + nameLength), method: directory.readUInt16LE(at + 10), crc: directory.readUInt32LE(at + 16), packed: directory.readUInt32LE(at + 20), size: directory.readUInt32LE(at + 24), offset: directory.readUInt32LE(at + 42) });
		at += 46 + nameLength + extra + comment;
	}
	const content = async e => {
		const header = read(e.offset, 30), raw = read(e.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), e.packed);
		const data = e.method === 0 ? raw : e.method === 8 ? await inflate(raw) : stop(`不支持的压缩方式：${e.name}`);
		if (data.length !== e.size || zlib.crc32(data) !== e.crc) stop(`文件损坏：${e.name}`);
		return data;
	};
	return { entries, content, close: () => fs.closeSync(fd) };
}

export const contentsOf = entries => createHash("sha256").update(entries.map(e => `${e.path} ${e.size} ${e.crc}\n`).sort().join("")).digest("hex");
const strip = (name, levels = 0) => name.split("/").slice(levels).join("/");

async function unpack(source, file, game) {
	say(`  核对 ${path.basename(file)}……`);
	if (source.sha256) {
		const hash = createHash("sha256");
		for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 << 20 })) hash.update(chunk);
		if (hash.digest("hex") !== source.sha256) stop(`${path.basename(file)} 的内容和官方发布的不一致，可能没下载完整，或版本不对。请删除它再运行一次`);
	}
	const zip = readZip(file);
	try {
		const media = zip.entries.map(e => ({ ...e, path: strip(e.name, source.strip) })).filter(e => MEDIA.test(e.path));
		if (source.contents && contentsOf(media) !== source.contents) stop(`${path.basename(file)} 的内容和预期不一致。请删除它再运行一次`);
		const base = path.join(game, source.target);
		let next = 0;
		await Promise.all(Array.from({ length: 6 }, async () => {
			for (let e; (e = media[next++]); ) {
				const target = path.resolve(base, e.path);
				if (!target.startsWith(path.resolve(base) + path.sep)) stop(`压缩包里有不正常的路径：${e.name}`);
				fs.mkdirSync(path.dirname(target), { recursive: true });
				await fs.promises.writeFile(target, await zip.content(e));
			}
		}));
		return media.length;
	} finally {
		zip.close();
	}
}

async function fetchMedia() {
	const game = path.join(root, "game"), marker = path.join(game, ".素材版本"), version = createHash("sha256").update(JSON.stringify(SOURCES.map(s => s.sha256 ?? s.contents))).digest("hex").slice(0, 16);
	if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8").trim() === version) return say("✔ 素材已经下载过，跳过");
	const { bavail, bsize } = fs.statfsSync(root), missing = SOURCES.filter(s => !fs.existsSync(path.join(root, s.file)));
	const need = 1.5 + missing.reduce((n, s) => n + s.megabytes / 1024, 0);
	if (!process.env.SETUP_TEST && (bavail * bsize) / 2 ** 30 < need) stop(`磁盘空间不够：需要约 ${need.toFixed(1)} GB，只剩 ${((bavail * bsize) / 2 ** 30).toFixed(1)} GB`);
	for (const source of SOURCES) {
		const file = path.join(root, source.file), own = fs.existsSync(file);
		say(`${source.name}${own ? "：使用安装目录里已有的 " + source.file : `，约 ${source.megabytes} MB\n  来自 ${source.url}`}`);
		if (!own) await download(source, file);
		const count = await unpack(source, file, game);
		say(`✔ 取出 ${count} 个素材文件`);
		if (!own) fs.rmSync(file); // 自己放进来的不删
	}
	fs.writeFileSync(marker, version + "\n");
}

async function main() {
	process.umask(0o022);
	if (!fs.existsSync(root)) stop('没有挂载安装目录。请在一个空文件夹里运行：\n  docker run --rm -it --user 0 -v "${PWD}:/install" 镜像 setup');
	try {
		fs.accessSync(root, fs.constants.W_OK);
	} catch {
		stop("安装目录不能写入，命令里要带上 --user 0");
	}
	if (!automatic && !process.stdin.isTTY) stop("需要在终端里运行（命令里带上 -it），或者加 --yes 使用默认设置");
	const settings = path.join(root, ".env");
	let configured = fs.existsSync(settings);
	if (configured) say("已经有 .env，沿用原来的设置。想重新设置就先删除它");
	else {
		say("无名杀安装向导。直接回车使用默认值。\n");
		const domain = (await ask("域名（要让外网的朋友来玩才需要；只在局域网玩就直接回车）：", "domain", v => (v && !/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(v) ? "格式不对，例如 game.example.com" : ""), "")).toLowerCase();
		const port = domain ? "80" : await ask("网页端口 [80]：", "port", v => (/^\d+$/.test(v) && v >= 1 && v <= 65535 ? "" : "请输入 1 到 65535 的数字"), "80");
		const accounts = /^(y|yes|是|on)$/i.test(await ask("启用账号系统？每人用自己的账号登录，昵称、头像和设置跟着账号走 [Y/n]：", "accounts", v => (/^(y|yes|是|on|n|no|否|off)$/i.test(v) ? "" : "请输入 y 或 n"), automatic && option("password") ? "n" : "y"));
		const password = accounts ? "" : await ask(`登录密码（${domain ? "公网上建议设置；" : ""}不要密码就直接回车）：`, "password", v => (v && !/^[A-Za-z0-9._~!@%^*+=-]{6,72}$/.test(v) ? "要 6 到 72 位，只能用字母、数字和 . _ ~ ! @ % ^ * + = -" : ""), "");
		if (password && !domain) say("  提示：局域网用的是 HTTP，密码在网络里不加密，不要用和别处相同的密码");
		// 联机连接不经过登录，所以有密码时用别人猜不到的路径
		const lobby = password && !accounts ? `/lobby/${randomBytes(12).toString("base64url")}` : "/lobby";
		const values = { IMAGE: process.env.NONAME_IMAGE ?? "noname:local", MEDIA_DIR: "./game", SITE_ADDRESS: domain || ":8080", ACCOUNTS: accounts ? "on" : "off", SITE_PASSWORD: password && `'${password}'`, HTTP_PORT: port, LOBBY_PATH: lobby };
		let env = fs.readFileSync(path.join(templates, ".env.example"), "utf8").replaceAll("\r\n", "\n");
		for (const [key, value] of Object.entries(values)) {
			if (!new RegExp(`^${key}=`, "m").test(env)) stop(`配置模板里缺少 ${key}`);
			env = env.replace(new RegExp(`^${key}=.*$`, "m"), () => `${key}=${value}`);
		}
		let compose = fs.readFileSync(path.join(templates, "docker-compose.yml"), "utf8").replaceAll("\r\n", "\n");
		const cut = (pattern, what) => (pattern.test(compose) ? (compose = compose.replace(pattern, "")) : stop(`编排模板里找不到${what}`));
		cut(/^    build:\n(?:      .*\n)+/m, "构建设置");
		// 局域网用不到 HTTPS，不占用 443，免得和别的程序冲突
		if (!domain) cut(/^      - "\$\{HTTPS_PORT:-443\}.*\n/gm, "HTTPS 端口");
		fs.mkdirSync(path.join(root, "webp"), { recursive: true });
		fs.writeFileSync(path.join(root, "docker-compose.yml"), compose);
		fs.writeFileSync(settings, env, { mode: 0o600 });
	}
	prompt?.close();
	if (argv.includes("--skip-media")) say("按要求跳过素材下载：能进游戏，但没有图片和声音");
	else await fetchMedia();

	// 以 root 运行，写出的文件还给安装目录的主人
	const owner = fs.statSync(root);
	if (process.getuid?.() === 0 && owner.uid !== 0) {
		for (const name of ["game", "webp", "docker-compose.yml", ".env"]) {
			const top = path.join(root, name);
			if (!fs.existsSync(top)) continue;
			fs.lchownSync(top, owner.uid, owner.gid);
			if (fs.statSync(top).isDirectory()) for (const e of fs.readdirSync(top, { recursive: true })) fs.lchownSync(path.join(top, e), owner.uid, owner.gid);
		}
	}
	const env = Object.fromEntries(fs.readFileSync(settings, "utf8").split("\n").filter(l => /^[A-Z_]+=/.test(l)).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
	const lan = env.SITE_ADDRESS?.startsWith(":");
	say(`
✔ 准备好了。在这个文件夹里运行：
    docker compose up -d${env.ACCOUNTS === "on" ? "\n再创建管理员账号（自己定账号名和密码）：\n    docker compose exec noname admin\n管理后台在网站的 /admin，朋友注册要用的邀请码在那里生成" : ""}
然后用 Edge 或 Chrome 打开：${lan ? `http://这台电脑的局域网地址${env.HTTP_PORT === "80" ? "" : ":" + env.HTTP_PORT}（本机用 http://localhost${env.HTTP_PORT === "80" ? "" : ":" + env.HTTP_PORT}）` : `https://${env.SITE_ADDRESS}`}${env.SITE_PASSWORD ? "\n用户名 noname，密码是你刚才设置的（在 .env 里可以改）" : ""}${lan ? "" : `\n域名要先解析到这台服务器，并放行 80 和 443 端口，才能自动申请证书`}
停止：docker compose down    更新：docker compose pull，再 docker compose up -d`);
}

if (!process.env.SETUP_IMPORT) {
	try {
		await main();
	} catch (e) {
		console.error(e instanceof Stop ? `✖ ${e.message}` : `✖ 出错了：${e.stack}`);
		process.exitCode = 1;
	} finally {
		prompt?.close();
	}
}
export { SOURCES, MEDIA, readZip, strip, unpack };
