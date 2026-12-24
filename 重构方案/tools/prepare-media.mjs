// 从两个官方压缩包取出图片、音频、字体，供测试使用。约 40 秒，1.4 GB。
// 用法：node tools/prepare-media.mjs [压缩包所在目录] [输出目录]   之后设置环境变量 GAME_DIR 指向输出目录
import fs from "node:fs";
import path from "node:path";
const [from = "D:/claude/_downloads", to = "D:/claude-work/media"] = process.argv.slice(2);
process.env.SETUP_IMPORT = "1";
const { SOURCES, unpack } = await import("../deploy/docker/setup.mjs");
if (fs.existsSync(path.join(to, "image"))) console.log(`${to} 里已经有素材`);
else for (const [i, name] of ["noname.full.zip", "decadeUI-main.zip"].entries()) console.log(name, await unpack(SOURCES[i], path.join(from, name), to), "个文件");
console.log(`$env:GAME_DIR = "${path.resolve(to)}"`);
