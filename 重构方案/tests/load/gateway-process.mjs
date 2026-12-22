// 压测用：在单独的进程里运行网关，每秒上报内存和 CPU，不和模拟玩家混在一起
import { createGateway } from "../../online/gateway.ts";

const gateway = createGateway({ ...JSON.parse(process.argv[2] ?? "{}"), port: 0 });
const port = await gateway.start();
process.send({ port });
let last = process.cpuUsage(), at = process.hrtime.bigint(), lagAt = performance.now(), lag = 0;
setInterval(() => {
	const now = performance.now();
	lag = Math.max(lag, now - lagAt - 50);
	lagAt = now;
}, 50);
setInterval(() => {
	const cpu = process.cpuUsage(last), t = process.hrtime.bigint();
	const { rss, heapUsed } = process.memoryUsage();
	process.send({ rss, heapUsed, cpu: (cpu.user + cpu.system) / 1000 / (Number(t - at) / 1e6), lag });
	last = process.cpuUsage();
	at = t;
	lag = 0;
}, 1000);
process.on("disconnect", () => process.exit(0));
