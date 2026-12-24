// 建仓库、保存自动构建要用的 Docker Hub 令牌、推送代码、等待构建结果。可以反复运行，已经做过的会跳过。
// 用法：node publish.mjs [--name noname] [--public] [--replace-history] [--yes]
//   --public  推送后把两边的仓库改成公开。不加时，新建的仓库都是私有的，已有仓库的可见性不变
// 令牌从 D:\vps\git 读取（可用环境变量 CREDENTIALS_DIR 改）。只发给 GitHub 和 Docker Hub 官方接口，不显示、不写入任何文件或 git 配置。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import sodium from "libsodium-wrappers";

const argv = process.argv.slice(2);
const name = argv.includes("--name") ? argv[argv.indexOf("--name") + 1] : "noname";
if (!/^[a-z0-9][a-z0-9._-]{1,60}$/.test(name)) throw new Error("仓库名只能用小写字母、数字、点、横线");
const makePublic = argv.includes("--public");
// 本地重写过提交历史时才用：以本地的替换网上的。只替换这台电脑上有过的提交，别人推上去的不会被盖掉
const replaceHistory = argv.includes("--replace-history");
const branches = ["main", "refactor"], tags = ["original"];
const credentials = process.env.CREDENTIALS_DIR ?? "D:/vps/git";
const repo = process.env.PUBLISH_REPO ?? path.resolve(import.meta.dirname, "../../..");
const git = [process.env.GIT, "D:/py+nodejs/git/PortableGit/cmd/git.exe"].find(f => f && fs.existsSync(f)) ?? "git";
// 仅供测试：所有请求发到本机的假服务器。只接受本机地址，避免令牌被发到别处
const fake = process.env.PUBLISH_FAKE;
if (fake && !/^http:\/\/127\.0\.0\.1:\d+$/.test(fake)) throw new Error("PUBLISH_FAKE 只能是本机地址");
const GITHUB = fake ? `${fake}/github` : "https://api.github.com", DOCKER = fake ? `${fake}/docker` : "https://hub.docker.com";

const secrets = [];
const hide = text => secrets.reduce((t, s) => t.replaceAll(s, "******"), String(text));
const say = text => console.log(hide(text));
class Stop extends Error {}
const stop = text => {
	throw new Stop(text);
};
const ask = async question => {
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	try {
		return (await rl.question(question)).trim();
	} finally {
		rl.close();
	}
};
const request = async (url, { method = "GET", token, body, scheme = "Bearer" } = {}) => {
	const response = await fetch(url, {
		method,
		headers: { "User-Agent": "noname-publish", ...(url.startsWith(GITHUB) ? { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } : { Accept: "application/json" }), ...(token && { Authorization: `${scheme} ${token}` }), ...(body && { "Content-Type": "application/json" }) },
		body: body && JSON.stringify(body),
	});
	const text = await response.text();
	let data = {};
	try {
		data = JSON.parse(text);
	} catch {}
	return { status: response.status, ok: response.ok, data, text, headers: response.headers, why: hide(data.message ?? data.detail ?? text.slice(0, 200)) };
};

function readTokens() {
	if (!fs.existsSync(credentials)) stop(`找不到凭证文件夹 ${credentials}`);
	const files = fs.readdirSync(credentials).filter(f => /\.(txt|md)$/i.test(f)).map(f => [f, fs.readFileSync(path.join(credentials, f), "utf8").replace(/^\uFEFF/, "")]);
	const find = pattern => files.map(([, text]) => text.match(pattern)?.[0]).find(Boolean);
	const github = find(/\b(github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/), docker = find(/\bdckr_(pat|oat)_[A-Za-z0-9_-]{10,}/);
	if (!github) stop(`${credentials} 里没有找到 GitHub 令牌（应以 ghp_ 或 github_pat_ 开头）`);
	if (!docker) stop(`${credentials} 里没有找到 Docker Hub 令牌（应以 dckr_pat_ 开头）`);
	secrets.push(github, docker);
	// 用户名：写了“用户名：xx”或 docker login -u xx 的直接用；否则取令牌以外唯一像用户名的一行
	const text = files.find(([, t]) => t.includes(docker))[1].replaceAll(docker, " ");
	const named = text.match(/(?:-u|--username|username|user|用户名|账号)\s*[:=：]?\s*["']?([a-z0-9]{4,30})\b/i)?.[1];
	const lines = text.split(/\s+/).filter(w => /^[a-z0-9]{4,30}$/.test(w) && !["docker", "login", "username", "password", "token"].includes(w));
	return { github, docker, dockerUser: named ?? (lines.length === 1 ? lines[0] : undefined) };
}

async function main() {
	await sodium.ready;
	const tokens = readTokens();

	// ── 先把能查的都查完，再动手 ──
	const me = await request(`${GITHUB}/user`, { token: tokens.github });
	if (!me.ok) stop(`GitHub 不接受这个令牌（${me.status}），可能已过期`);
	const login = me.data.login, scopes = me.headers.get("x-oauth-scopes");
	if (scopes !== null && tokens.github.startsWith("ghp_")) {
		const missing = ["repo", "workflow"].filter(s => !scopes.split(/,\s*/).includes(s));
		if (missing.length) stop(`GitHub 令牌缺少权限：${missing.join("、")}。到 GitHub → Settings → Developer settings → Personal access tokens 勾选后再运行`);
	}
	const user = (tokens.dockerUser ?? (await ask("Docker Hub 用户名："))).toLowerCase();
	const signed = await request(`${DOCKER}/v2/auth/token`, { method: "POST", body: { identifier: user, secret: tokens.docker } });
	const jwt = signed.data.access_token;
	if (!signed.ok || !jwt) stop(`Docker Hub 登录失败（${signed.status}）：请检查用户名“${user}”和令牌是否对应`);
	secrets.push(jwt);

	const gitRun = (args, env = {}) => spawnSync(git, ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 1e8 });
	const heads = branches.map(b => [b, gitRun(["rev-parse", "--verify", "-q", `refs/heads/${b}`]).stdout.trim()]);
	if (heads.some(([, sha]) => !sha)) stop("本地缺少 main 或 refactor 分支");
	// 最早的提交，用来认出网上的仓库是不是这个项目。重写过历史时，本地备份分支里还有旧的那个
	const roots = gitRun(["rev-list", "--max-parents=0", ...(replaceHistory ? ["--all"] : ["main"])]).stdout.trim().split("\n");

	const repository = `${GITHUB}/repos/${login}/${name}`, image = `${DOCKER}/v2/namespaces/${user}/repositories`;
	let ours = false; // 仓库里已经是这个项目：公开与否是你之前自己决定的，沿用
	const there = await request(repository, { token: tokens.github });
	if (there.ok) {
		let known;
		for (const root of roots) if ((known = await request(`${repository}/commits/${root}`, { token: tokens.github })).ok) break;
		ours = known.ok;
		if (!there.data.private && !ours) stop(`GitHub 上已有公开仓库 ${login}/${name}，里面不是这个项目。为避免误公开，没有继续；请用 --name 换个名字`);
		if (!known.ok && known.status !== 409) stop(`GitHub 上已有 ${login}/${name}，但里面不是这个项目。请用 --name 换个名字`); // 409：空仓库
	} else if (there.status !== 404) stop(`查询 GitHub 仓库失败（${there.status}）：${there.why}`);
	const imageThere = await request(`${image}/${name}`, { token: jwt });
	if (imageThere.ok && !imageThere.data.is_private && !ours) stop(`Docker Hub 上已有公开的 ${user}/${name}。为避免误公开，没有继续；请改成私有，或用 --name 换个名字`);

	// 令牌通过环境变量交给 git，不出现在命令行、网址和配置文件里
	const target = fake ? process.env.PUBLISH_FAKE_REMOTE : `https://github.com/${login}/${name}.git`;
	const basic = Buffer.from(`x-access-token:${tokens.github}`).toString("base64");
	secrets.push(basic);
	const online = {
		GIT_TERMINAL_PROMPT: "0",
		GIT_CONFIG_COUNT: "2",
		GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
		GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
		GIT_CONFIG_KEY_1: "credential.helper",
		GIT_CONFIG_VALUE_1: "",
	};
	const leases = [];
	if (replaceHistory && there.ok) {
		const listed = gitRun(["ls-remote", "--heads", "--tags", "--refs", target], online);
		if (listed.status !== 0) stop(`读取网上的分支失败：\n${listed.stderr.trim()}`);
		for (const line of listed.stdout.trim().split("\n").filter(Boolean)) {
			const [sha, ref] = line.split("\t"), branch = ref.replace(/^refs\/(heads|tags)\//, "");
			if (!(ref.startsWith("refs/tags/") ? tags : branches).includes(branch)) continue;
			if (gitRun(["cat-file", "-e", `${sha}^{commit}`]).status !== 0) stop(`网上的 ${branch} 有这台电脑上没有的提交（${sha.slice(0, 7)}），替换会丢掉它，已停下`);
			// 推送那一刻网上若又变了，git 会拒绝
			leases.push(`--force-with-lease=${ref}:${sha}`);
		}
	}

	say(`将要做的事：
  1. GitHub 仓库 ${login}/${name}：${there.ok ? `已存在（${there.data.private ? "私有" : "公开"}），沿用` : "新建，私有"}
  2. Docker Hub 仓库 ${user}/${name}：${imageThere.ok ? `已存在（${imageThere.data.is_private ? "私有" : "公开"}），沿用` : "新建，私有"}
  3. 把 Docker Hub 令牌加密后存进 GitHub 的 Secrets，供自动构建使用
  4. 推送分支 ${heads.map(([b, sha]) => `${b}（${sha.slice(0, 7)}）`).join("、")} 和标签 ${tags.join("、")}，${leases.length ? "用本地的提交历史替换网上的" : "不合并、不强制覆盖"}${makePublic ? "\n  5. 把两边都改成公开：任何人都能看到全部代码、历史提交、构建日志，并下载镜像" : ""}`);
	if (!argv.includes("--yes") && !/^y(es)?$/i.test(await ask("确认继续？输入 y 回车："))) stop("已取消，什么都没做");

	// ── 建仓库 ──
	if (!there.ok) {
		const made = await request(`${GITHUB}/user/repos`, { method: "POST", token: tokens.github, body: { name, private: true, has_wiki: false, has_projects: false, description: "noname (GPL-3.0) with online play fixes" } });
		if (!made.ok) stop(`GitHub 建仓库失败（${made.status}）：${made.why}\n令牌需要能新建仓库；也可以在网页上手动建一个空的私有仓库 ${name}，再运行一次`);
		if (!made.data.private) stop("GitHub 建出来的仓库不是私有的，没有继续推送，请到网页上检查");
		say(`✔ GitHub 私有仓库已建好`);
	}
	if (!imageThere.ok) {
		const made = await request(image, { method: "POST", token: jwt, body: { name, namespace: user, description: "noname game server", registry: "docker.io", is_private: true } });
		if (!made.ok) stop(`Docker Hub 建仓库失败（${made.status}）：${made.why}\n请在 hub.docker.com 手动建一个私有仓库 ${name}，再运行一次。免费账号只能有 1 个私有仓库`);
		const checked = await request(`${image}/${name}`, { token: jwt });
		if (!checked.data.is_private) stop("Docker Hub 建出来的仓库不是私有的，没有继续，请到网页上检查");
		say("✔ Docker Hub 私有仓库已建好");
	}

	// ── 自动构建要用的设置 ──
	const key = await request(`${repository}/actions/secrets/public-key`, { token: tokens.github });
	if (!key.ok) stop(`读取 GitHub Secrets 公钥失败（${key.status}）：${key.why}。细粒度令牌需要 Secrets 和 Variables 的读写权限`);
	for (const [secret, value] of [["DOCKERHUB_USERNAME", user], ["DOCKERHUB_TOKEN", tokens.docker]]) {
		const sealed = sodium.crypto_box_seal(sodium.from_string(value), sodium.from_base64(key.data.key, sodium.base64_variants.ORIGINAL));
		const saved = await request(`${repository}/actions/secrets/${secret}`, { method: "PUT", token: tokens.github, body: { encrypted_value: sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL), key_id: key.data.key_id } });
		if (!saved.ok) stop(`保存 ${secret} 失败（${saved.status}）：${saved.why}`);
	}
	const variable = { name: "DOCKERHUB_REPOSITORY", value: `${user}/${name}` };
	let saved = await request(`${repository}/actions/variables`, { method: "POST", token: tokens.github, body: variable });
	if (saved.status === 409) saved = await request(`${repository}/actions/variables/${variable.name}`, { method: "PATCH", token: tokens.github, body: variable });
	if (!saved.ok) stop(`保存构建变量失败（${saved.status}）：${saved.why}`);
	say("✔ 自动构建的设置已保存");

	// ── 推送 ──
	const pushed = gitRun(["push", ...leases, target, ...branches.map(b => `refs/heads/${b}:refs/heads/${b}`), ...tags.map(t => `refs/tags/${t}:refs/tags/${t}`)], online);
	if (pushed.status !== 0) stop(`推送失败：\n${pushed.stderr.trim().split("\n").slice(-8).join("\n")}`);
	say("✔ 代码已推送");

	// ── 改成公开，再用不带登录的请求确认别人真的能看到 ──
	if (makePublic) {
		const opened = await request(repository, { method: "PATCH", token: tokens.github, body: { private: false } });
		if (!opened.ok || !(await request(repository)).ok) stop(`GitHub 改公开失败（${opened.status}）：${opened.why}\n可以在网页上改：仓库 Settings → 最下面 Danger Zone → Change visibility`);
		say(`✔ GitHub 已公开：https://github.com/${login}/${name}`);
		const page = `${DOCKER}/v2/repositories/${user}/${name}/`, visible = async () => (await request(page)).data.is_private === false;
		if (!(await visible())) await request(`${page}privacy/`, { method: "POST", token: jwt, body: { is_private: false } });
		if (!(await visible())) await request(page, { method: "PATCH", token: jwt, body: { is_private: false } });
		if (await visible()) say(`✔ Docker Hub 已公开：https://hub.docker.com/r/${user}/${name}`);
		else say(`！Docker Hub 不让令牌改可见性，请自己点一下：打开 https://hub.docker.com/repository/docker/${user}/${name}/settings ，点 Make public`);
	}

	// ── Docker Hub 页面上的使用说明 ──
	const overview = fs.readFileSync(path.join(import.meta.dirname, "../../deploy/docker/DOCKERHUB.md"), "utf8").replaceAll("\r\n", "\n").replaceAll("makotokids/noname", `${user}/${name}`).trim();
	const summary = "无名杀网页版 + 联机大厅，一条命令安装，断线自动恢复（非官方）";
	const hub = `${DOCKER}/v2/repositories/${user}/${name}/`, synced = async () => (await request(hub, { token: jwt })).data.full_description?.trim() === overview;
	if (await synced()) say("✔ Docker Hub 的使用说明已是最新");
	else {
		const written = await request(hub, { method: "PATCH", token: jwt, body: { description: summary, full_description: overview } });
		if (written.ok && (await synced())) say(`✔ Docker Hub 的使用说明已更新：https://hub.docker.com/r/${user}/${name}`);
		else say(`！Docker Hub 不让令牌改使用说明（${written.status}：${written.why}）。可以自己贴：打开 https://hub.docker.com/repository/docker/${user}/${name}/general ，在 Repository overview 点编辑，粘贴 重构方案/deploy/docker/DOCKERHUB.md 的内容`);
	}

	// ── 等构建结果 ──
	const results = path.join(repo, ".publish");
	// 只有 main 会构建和发布
	const sha = heads.find(([b]) => b === "main")[1], wait = ms => new Promise(r => setTimeout(r, fake ? 10 : ms));
	fs.mkdirSync(results, { recursive: true });
	say(`正在等 GitHub 构建和检查，一般几分钟。也可以关掉窗口，之后在这里看：https://github.com/${login}/${name}/actions`);
	let runs = [];
	for (let i = 0; i < 240; i++) {
		const list = await request(`${repository}/actions/runs?head_sha=${sha}&per_page=20`, { token: tokens.github });
		if (list.status === 403) stop(`代码已推送，但令牌不能读取构建结果（需要 Actions 读取权限）。请在网页上查看`);
		runs = list.data.workflow_runs ?? [];
		if (runs.length && runs.every(r => r.status === "completed")) break;
		await wait(10_000);
	}
	if (!runs.length || runs.some(r => r.status !== "completed")) stop("等了 40 分钟还没有结果，请在网页上查看");
	const jobs = [], passed = runs.every(r => r.conclusion === "success");
	for (const run of runs) jobs.push(...((await request(`${repository}/actions/runs/${run.id}/jobs?per_page=50`, { token: tokens.github })).data.jobs ?? []));
	const report = [`${sha.slice(0, 7)} ${passed ? "success" : "failure"}`];
	for (const job of jobs) {
		report.push(`${job.conclusion === "success" ? "✔" : job.conclusion === "skipped" ? "－" : "✖"} ${job.name}`);
		for (const step of job.steps ?? []) if (step.conclusion === "failure") report.push(`    停在：${step.name}`);
		const log = await request(`${repository}/actions/jobs/${job.id}/logs`, { token: tokens.github });
		if (log.ok) fs.writeFileSync(path.join(results, `${job.name}.log`), hide(log.text));
	}
	fs.writeFileSync(path.join(results, "result.txt"), report.join("\n") + "\n");
	say(report.join("\n"));
	if (!passed) stop(`构建没有全部通过，日志在 ${results}。修好后再运行一次即可`);
	say(`✔ 全部完成。镜像：${user}/${name}:latest`);
}

try {
	await main();
} catch (e) {
	console.error(hide(e instanceof Stop ? `✖ ${e.message}` : `✖ 出错了：${e.cause?.code ?? ""} ${e.stack ?? e}`));
	process.exitCode = 1;
}
