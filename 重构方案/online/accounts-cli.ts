/**
 * 在服务器上创建管理员，或重设管理员密码。密码从标准输入读，不出现在命令行里。
 *   ACCOUNTS_DB=/data/accounts.db node accounts-cli.ts admin [账号名]
 */
import readline from "node:readline";
import { createAccounts } from "./accounts.ts";

const [command, given] = process.argv.slice(2);
const file = process.env.ACCOUNTS_DB;
const stop = (text: string): never => {
	console.error("✖ " + text);
	process.exit(1);
};
if (command !== "admin") stop("用法：accounts-cli.ts admin [账号名]");
if (!file) stop("没有设置 ACCOUNTS_DB，这个网站没有启用账号");

const terminal = !!process.stdin.isTTY;
const input = readline.createInterface({ input: process.stdin, output: process.stdout, terminal });
const lines = input[Symbol.asyncIterator]();
async function ask(question: string, hidden = false): Promise<string> {
	if (terminal) process.stdout.write(question);
	// 输入密码时不回显
	(input as any)._writeToOutput = hidden ? () => {} : (text: string) => process.stdout.write(text);
	const { value = "" } = await lines.next();
	if (hidden && terminal) process.stdout.write("\n");
	return value;
}

const accounts = createAccounts(file!);
try {
	const name = given || (terminal && (await ask("管理员账号名 [admin]：")).trim()) || "admin";
	const existing = accounts.findUser(name);
	if (existing) console.log(`账号 ${existing.name} 已存在，将重设密码并设为管理员`);
	const password = await ask("密码（6 位以上，输入时不显示）：", true);
	if (terminal && password !== (await ask("再输一次：", true))) throw new Error("两次输入的密码不一样");
	if (existing) {
		await accounts.setPassword(existing.id, password);
		accounts.updateUser(existing.id, { role: "admin", disabled: false });
	} else await accounts.createUser(name, password, "admin");
	console.log(`✔ 管理员 ${name} 可以登录了。后台地址是网站的 /admin`);
} catch (error) {
	console.error("✖ " + (error as Error).message);
	process.exitCode = 1;
} finally {
	input.close();
	accounts.close();
}
