import { createGateway, defaults } from "./gateway.ts";
import type { GatewayOptions } from "./gateway.ts";

/** 环境变量名 → 配置项。未设置时用默认值；写错时直接报错，不悄悄忽略。 */
const variables: Record<string, Exclude<{ [K in keyof typeof defaults]: (typeof defaults)[K] extends number ? K : never }[keyof typeof defaults], never>> = {
	PORT: "port",
	HEARTBEAT_MS: "heartbeatMs",
	PEER_GRACE_MS: "peerGraceMs",
	HOST_GRACE_MS: "hostGraceMs",
	KEY_TIMEOUT_MS: "keyTimeoutMs",
	MAX_PAYLOAD_BYTES: "maxPayloadBytes",
	MAX_SESSIONS: "maxSessions",
};

const options: GatewayOptions = { host: process.env.HOST ?? "" };
for (const [name, key] of Object.entries(variables)) {
	const raw = process.env[name];
	if (!raw) continue;
	const value = Number(raw);
	if (!Number.isInteger(value) || value <= 0) {
		console.error(`${name} 必须是正整数，当前是：${raw}`);
		process.exit(1);
	}
	options[key] = value;
}
// 提示断线和丢弃连接的时限跟着心跳走，保证能容忍丢一次心跳
const heartbeat = options.heartbeatMs ?? defaults.heartbeatMs;
options.quietMs = Math.round(heartbeat * 2.4);
options.deadMs = heartbeat * 6;

// 启用账号时，向文件服务核对每条连接是谁
const { ACCOUNTS_URL } = process.env;
if (ACCOUNTS_URL)
	options.identify = async cookie => {
		const response = await fetch(ACCOUNTS_URL, { headers: { cookie: cookie ?? "" }, signal: AbortSignal.timeout(5000) });
		if (response.status === 401) return null;
		if (!response.ok) throw new Error(`账号服务返回 ${response.status}`);
		return (await response.json()).onlineKey;
	};

const gateway = createGateway(options);
console.log(`联机网关已启动，端口 ${await gateway.start()}`);

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => gateway.stop().then(() => process.exit(0)));
