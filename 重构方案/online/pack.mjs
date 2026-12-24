/**
 * 启动包：把启动要用的几百个代码文件合成一个压缩文件。第一次打开时一次下完，不必一个个排队（见 start.ts）。
 *
 * 格式是逐行的 JSON：第一行 { files, chars }，之后每行一个文件 { u 网址, t 类型, b 内容, e 是否 base64 }。
 * 发布时生成；文件服务启动时核对，和实际要发的内容对不上就不提供，浏览器会照常逐个下载。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { modules } from "./engine-patches.mjs";

const TYPES = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".atlas": "text/plain; charset=utf-8", ".skel": "application/octet-stream" };
const pages = path.join(import.meta.dirname, "pages");

/** 某个网址实际会发出的内容；没有就返回 null */
export function contentOf(url, root, overlay) {
	const script = overlay(url);
	if (script !== null) return Buffer.from(script);
	const own = /^\/online\/((?:[\w-]+\.css|art\/[\w-]+\.svg))$/.exec(url), file = own ? path.join(pages, own[1]) : path.join(root, url);
	return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file) : null;
}
const digest = contents => {
	const hash = createHash("sha256");
	for (const [url, data] of contents) {
		// 不同版本的 Node 去掉类型后，留下的空白不一样，作用相同。打包和运行的机器版本可能不同，所以这几个核对源文件
		const checked = modules[url] ? fs.readFileSync(path.join(import.meta.dirname, modules[url])) : data;
		hash.update(`${url} ${checked.length}\n`).update(checked);
	}
	return hash.digest("hex");
};
const collect = (urls, root, overlay) => urls.map(url => [url, contentOf(url, root, overlay)]).filter(([, data]) => data);

/** 生成 pack.br 和 pack.json（核对用） */
export async function writePack(target, urls, root, overlay) {
	const contents = collect(urls, root, overlay);
	const lines = contents.map(([u, data]) => {
		const extension = path.extname(u), binary = extension === ".skel";
		return JSON.stringify({ u, t: TYPES[extension], b: data.toString(binary ? "base64" : "utf8"), ...(binary && { e: 1 }) });
	});
	const body = lines.join("\n") + "\n", text = JSON.stringify({ files: lines.length, chars: body.length }) + "\n" + body;
	const small = await promisify(zlib.brotliCompress)(text, { params: { [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT, [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(text) } });
	fs.writeFileSync(target + ".br", small);
	fs.writeFileSync(target + ".json", JSON.stringify({ digest: digest(contents), urls: contents.map(([url]) => url) }));
	return { files: lines.length, before: Buffer.byteLength(text), after: small.length };
}

/** 核对通过就返回压缩包的路径，否则 null */
export function checkPack(target, root, overlay, warn = console.error) {
	try {
		if (!fs.existsSync(target + ".br")) return null;
		const { digest: expected, urls } = JSON.parse(fs.readFileSync(target + ".json", "utf8"));
		if (digest(collect(urls, root, overlay)) === expected) return target + ".br";
		warn("启动包和现在的文件不一致，不使用它。重新生成发布包可以解决");
	} catch (e) {
		warn(`启动包不能用：${e.message}`);
	}
	return null;
}
