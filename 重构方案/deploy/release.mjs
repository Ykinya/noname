// 生成发布包：Docker 镜像和 VPS 用的是同一份。不含图片、音频、字体。
// 用法：node release.mjs <输出目录> [版本号]
//   <输出>/www   游戏代码，已做加载优化，并带预先压缩的 .br
//   <输出>/app   只读文件服务、联机网关、部署脚本
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";

process.env.UV_THREADPOOL_SIZE ??= "8";
const [outArg, version = "dev"] = process.argv.slice(2);
if (!outArg || !/^[\w.-]+$/.test(version)) throw new Error("用法：node release.mjs <输出目录> [版本号，只能用字母、数字、点、横线]");
const plan = path.resolve(import.meta.dirname, ".."), game = path.resolve(plan, "../noname"), out = path.resolve(outArg);
if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`输出目录不是空的：${out}`);
const www = path.join(out, "www"), app = path.join(out, "app");

/** 与 .gitignore 里列出的一致：这些由各处自己的素材目录提供 */
const MEDIA = /\.(png|jpe?g|gif|webp|ico|mp3|wav|ogg|mp4|woff2?|ttf)$/i;
const notMedia = source => !MEDIA.test(source);
fs.cpSync(game, www, { recursive: true, filter: notMedia });
// 源码目录只供开发，运行时不读取，还会让人误以为能改
fs.rmSync(path.join(www, "src"), { recursive: true, force: true });

const patch = (file, pairs) => {
	const target = path.join(www, file);
	let text = fs.readFileSync(target, "utf8").replaceAll("\r\n", "\n");
	for (const [from, to, count] of pairs) {
		const found = text.split(from).length - 1;
		if (found !== count) throw new Error(`${file}：预期 ${count} 处，实际 ${found} 处：${from.slice(0, 60)}`);
		text = text.replaceAll(from, () => to);
	}
	fs.writeFileSync(target, text);
};
// 字体下载期间先用系统字体显示，不让文字空着
patch("noname/init/index.js", [["@font-face {font-family:", "@font-face {font-display: swap; font-family:", 5]]);
const extensionCss = "extension/十周年UI/src/styles/extension.css";
patch(extensionCss, [["@font-face {", "@font-face {\n\tfont-display: swap;", fs.readFileSync(path.join(www, extensionCss), "utf8").split("@font-face {").length - 1]]);
// 背景音乐等游戏本身加载完再下载
patch("noname/ui/create/index.js", [
	[
		`    game.playBackgroundMusic();\n    ui.backgroundMusic.autoplay = true;`,
		`    setTimeout(() => { if (!ui.backgroundMusic.getAttribute("src")) game.playBackgroundMusic(); }, 10000);\n    ui.backgroundMusic.autoplay = true;`,
		1,
	],
]);
// 提前告诉浏览器要下载哪些模块，不必等一层层解析。清单由 tools/capture-preload.mjs 生成，多了少了都不影响运行
const preload = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "preload.json"), "utf8")).filter(url => fs.existsSync(path.join(www, url)) || url.startsWith("/online/"));
// 即时编译 TypeScript 用的 Service Worker：公网玩家用不到，还会让首次打开多重载一遍；局域网用 http 打开时更会弹窗报错
{
	const file = path.join(www, "index.html"), text = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n"), blocks = text.match(/<script type="module">\/\/ src\/entry\.ts\n[^]*?<\/script>/g);
	if (blocks?.length !== 1 || !blocks[0].includes("serviceWorker.register")) throw new Error("index.html：找不到 Service Worker 的注册代码");
	fs.writeFileSync(file, text.replace(blocks[0], () => '<script type="module">\nnavigator.serviceWorker?.getRegistrations().then(list => list.forEach(r => /\\/online\\/sw\\.js/.test((r.active ?? r.waiting ?? r.installing)?.scriptURL) || r.unregister()));\n</script>'));
}
patch("index.html", [[`\t<meta charset="UTF-8" />\n`, `\t<meta charset="UTF-8" />\n\t<meta name="darkreader-lock">\n${preload.map(url => `<link rel="modulepreload" href="${url}">\n`).join("")}`, 1]]);

// ── 服务端 ──
const copy = (from, to, filter) => fs.cpSync(path.join(plan, from), path.join(app, to), { recursive: true, filter });
copy("online", "online", source => !/[\\/](node_modules|test)([\\/]|$)/.test(source));
copy("deploy/files", "deploy/files");
copy("deploy/vps", "deploy/vps");
// 安装向导用的模板
copy("deploy/docker-compose.yml", "deploy/docker-compose.yml");
copy("deploy/.env.example", "deploy/.env.example");
execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: path.join(app, "online"), stdio: "inherit", shell: process.platform === "win32" });
const { patchedPaths } = await import("../online/engine-patches.mjs");
// 启动包：第一次打开时一次下完，见 online/pack.mjs。清单由 tools/capture-pack.mjs 生成。压缩较慢，和后面的逐个压缩同时进行
const packing = (async () => {
	const { createEngineOverlay } = await import("../online/engine-patches.mjs"), { writePack } = await import("../online/pack.mjs");
	const { files, before, after } = await writePack(path.join(app, "pack"), JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "pack.json"), "utf8")), www, createEngineOverlay(www));
	console.log(`启动包：${files} 个文件，${(before / 1e6).toFixed(1)} → ${(after / 1e6).toFixed(1)} MB`);
})();
fs.writeFileSync(path.join(app, "patched-paths.txt"), patchedPaths.join("\n") + "\n");
fs.writeFileSync(path.join(out, "version.json"), JSON.stringify({ version, node: ">=22.18" }) + "\n");

// ── 预先压缩 ──
const brotli = promisify(zlib.brotliCompress);
const files = fs.readdirSync(www, { recursive: true, withFileTypes: true }).filter(e => e.isFile() && /\.(js|css|json|html|svg|atlas|txt)$/.test(e.name)).map(e => path.join(e.parentPath, e.name));
let before = 0, after = 0, next = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
	for (let file; (file = files[next++]); ) {
		const data = fs.readFileSync(file);
		if (data.length < 600) continue;
		const small = await brotli(data, { params: { [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT, [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
		if (small.length >= data.length) continue;
		fs.writeFileSync(file + ".br", small);
		before += data.length;
		after += small.length;
	}
}));
await packing;
console.log(`发布包 ${version}：${files.length} 个代码文件，预加载 ${preload.length} 个模块，压缩 ${(before / 1e6).toFixed(1)} → ${(after / 1e6).toFixed(1)} MB`);
