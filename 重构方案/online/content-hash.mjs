// 计算游戏代码和各扩展的内容哈希，供联机时比较双方是否一致。只看代码和数据文件，不含图片、音频和样式。
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ENGINE = ["noname", "character", "card", "mode"];
const CODE = /\.(js|ts|json)$/;

async function walk(dir) {
	const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
	const found = await Promise.all(
		entries.map(e => {
			if (e.name === "node_modules" || e.name.startsWith(".")) return [];
			const file = path.join(dir, e.name);
			return e.isDirectory() ? walk(file) : CODE.test(e.name) ? [file] : [];
		})
	);
	return found.flat();
}

/** 依次执行一批任务，同时最多 32 个：一次打开上千个文件会超过系统限制 */
async function pool(tasks) {
	const results = [];
	let next = 0;
	await Promise.all(Array.from({ length: 32 }, async () => {
		for (let i; (i = next++) < tasks.length; ) results[i] = await tasks[i]();
	}));
	return results;
}

/**
 * 返回一个函数，结果形如 { engine, extensions: { 名字: { hash, info } } }。
 * 文件的大小和修改时间都没变就不重新读取。超过 checkMs 后的第一次查询仍立即返回上次的结果，同时在后台检查更新。
 */
export function createContentHash(root, { checkMs = 60_000 } = {}) {
	const files = new Map(); // 文件 → { stamp, digest }
	let result, checkedAt = 0, running;

	const hashFiles = async dirs => {
		const total = createHash("sha256");
		const list = (await Promise.all(dirs.map(dir => walk(path.join(root, dir))))).flat().map(file => [path.relative(root, file).replaceAll("\\", "/"), file]);
		list.sort((a, b) => (a[0] < b[0] ? -1 : 1));
		const digests = await pool(
			list.map(([, file]) => async () => {
				const { size, mtimeMs } = await fs.promises.stat(file);
				const stamp = `${size}:${mtimeMs}`;
				const known = files.get(file);
				if (known?.stamp === stamp) return known.digest;
				// 换行符不影响内容：同一份代码在 Windows 和 Linux 上应当得到相同结果
				const text = (await fs.promises.readFile(file, "utf8")).replaceAll("\r\n", "\n");
				const digest = createHash("sha256").update(text).digest("base64url");
				files.set(file, { stamp, digest });
				return digest;
			})
		);
		list.forEach(([name], i) => total.update(`${name}:${digests[i]}\n`));
		return total.digest("hex").slice(0, 16);
	};
	const compute = async () => {
		const extensions = {};
		const dirs = await fs.promises.readdir(path.join(root, "extension"), { withFileTypes: true }).catch(() => []);
		for (const { name } of dirs.filter(d => d.isDirectory())) {
			let info = {};
			try {
				info = JSON.parse(await fs.promises.readFile(path.join(root, "extension", name, "info.json"), "utf8"));
			} catch {} // 没有或写错了：按未声明处理
			const { version, minNonameVersion, maxTestedVersion, level, affectsRules } = info;
			extensions[name] = { hash: await hashFiles([`extension/${name}`]), info: { name, version, minNonameVersion, maxTestedVersion, level, affectsRules } };
		}
		return { engine: await hashFiles(ENGINE), extensions };
	};
	const read = async () => {
		if (!result || Date.now() - checkedAt >= checkMs) {
			running ??= compute()
				.then(r => ((result = r), (checkedAt = Date.now()), r))
				.finally(() => (running = undefined));
			running.catch(() => {}); // 后台检查失败时继续用上次的结果
		}
		return result ?? running;
	};
	/** 等后台检查结束（测试用） */
	read.settled = async () => void (await running);
	return read;
}
