# 测试说明

需要 Node 22.18 以上，以及 Edge 或 Chrome。图片和音频要先取出来：运行 `node tools/prepare-media.mjs`，再按它的提示设置环境变量 `GAME_DIR`。测试用临时的浏览器配置，不影响你自己的浏览器；只监听本机端口。

首次运行联机和压测前，先装网关唯一的依赖：

```powershell
npm ci --prefix "D:\claude-work\重构方案\online"
```

以下命令都在 `D:\claude-work\重构方案` 目录下执行。

| 测什么 | 命令 | 用时 |
|---|---|---|
| 网关、补丁、扩展检查的单元测试 | `npm test --prefix online` | 20 秒 |
| 结算对照：十周年 UI 与引擎原版逐行比较 | `node tests/parity/run.mjs --games 200 --seed 2000 --workers 8 --a off --b new` | 12 分钟 |
| 皮肤截图对照（原版 / 现在） | `node tests/visual/run.mjs --a old --b new --out 截图目录` | 1 分钟 |
| 样式等价：同一画面换样式表，逐元素比较 | `node tests/visual/css-swap.mjs` | 1.5 分钟 |
| 模拟真人点击：选将、出牌、技能按钮、武将面板 | `node tests/visual/interact.mjs` | 1 分钟 |
| 新手向导的按钮看得见、点得到 | `node tests/visual/tutorial.mjs` | 1 分钟 |
| 覆写登记核对 | `node tests/overrides/check.mjs` | 40 秒 |
| 模块引用；加 `--unused` 列出没用到的代码 | `node tests/static/modules.mjs` | 1 秒 |
| 广播函数有没有引用接收方没有的变量 | `node --expose-internals tests/static/broadcast.mjs` | 1 秒 |
| 真机联机场景：`blips` `pending` `grace` `hostdrop` `timeout` `timeout-select` `rules` `menu` `play` | `node tests/online/e2e.mjs blips` | 各 0.5–1 分钟 |
| 打完保留房间：回到原房间、房主离开由成员接手 | `node tests/online/e2e.mjs again --members 2` | 2 分钟 |
| 账号：注册、换设备载入、换账号不串、重置、后台 | `node tests/online/accounts.mjs 截图目录` | 30 秒 |
| 大厅、好友、邀请进房、聊天、牌局按钮（`desktop` `wide` `phone`） | `node tests/online/social.mjs desktop 截图目录` | 35 秒 |
| 技能栏分主动和被动，六套皮肤 | `node tests/visual/skillbar.mjs on phone 截图目录` | 20 秒 |
| 主界面按钮、联机地址、问题反馈、单机手气卡（`desktop` `phone`） | `node tests/online/shell.mjs desktop 截图目录` | 35 秒 |
| 联机 19 种玩法的候选武将数和手气卡，每次一种（名单见文件开头）；最后一项是选将数量 | `node tests/online/modes.mjs identity 截图目录 50` | 40 秒 |
| 单机各模式的选将数量，每次一种 | `node tests/visual/choices.mjs identity 50 截图目录` | 20 秒 |
| 牌桌操作：拖牌、装备按钮、技能详情、结算框，六套皮肤（`desktop` `wide` `phone`） | `node tests/visual/table.mjs on desktop 截图目录` | 35 秒 |
| 单机的无懈可击、闪：“自动选择”“自动确认”各种开关下都不卡住（四种开关写成 `11` `10` `01` `00`，后面是皮肤和 `desktop` `phone`） | `node tests/visual/wuxie.mjs 11 on desktop 截图目录` | 40 秒 |
| 联机的无懈可击：两人同时被问、先后抵消、同时回答 | `node tests/online/wuxie.mjs 11 截图目录` | 45 秒 |
| 玩家改过的设置：全部改一遍，重新打开、换设备后逐项对比 | `node tests/online/habits.mjs` | 35 秒 |
| 代码缓存：不重复下载、更新后换新、装不上时照常 | `node tests/online/cache.mjs` | 25 秒 |
| 设置界面（`desktop` `phone` `portrait`） | `node tests/visual/settings.mjs phone 截图目录` | 15 秒 |
| 六套皮肤的按钮：点得到、不重叠、够大 | `node tests/visual/buttons.mjs on phone 截图目录` | 20 秒 |
| 手机流程：竖屏登录、横过来、进大厅、开房 | `node tests/visual/mobile.mjs 截图目录` | 20 秒 |
| 慢网络下的打开速度 | `node tests/load/pageload.mjs 发布目录 --webp D:\claude-work\webp` | 1 分钟 |
| 起始页与安全模式 | `node tests/online/startpage.mjs` | 20 秒 |
| 上线检查：入口规则，真实浏览器进游戏、连大厅 | `node tests/deploy/smoke.mjs 网址 联机路径` | 1 分钟 |
| 部署与回滚演练（只能在一次性的 Linux 上，GitHub 自动运行） | `tests/deploy/drill.sh` | 几分钟 |
| 【直辩】的十种局面 | `node tests/skills/zhibian.mjs` | 1 分钟 |
| 联机时每人都带某个技能 | `node tests/online/e2e.mjs play --skill twzhibian` | 1 分钟 |
| 安装向导 | `node --test tests/deploy/setup.test.mjs` | 3 秒 |
| 推送脚本 | `npm test --prefix tools/publish` | 10 秒 |
| WebP | `node tests/visual/webp.mjs D:\claude-work\webp` | 40 秒 |
| 压测 | `node tests/load/run.mjs --minutes 60` | 自定 |

说明：

- **结算对照**里 `off` 是关闭十周年 UI，`new` 是当前代码，`old` 是原版。对局由 AI 打，随机数固定，所以两边应当逐行相同。
- 对照时有几处差异会先抹平，因为它们不是结算：手牌的排列顺序、“新杀”等武将名前缀、引擎多打的一行空“获得了”。
- 皮肤截图对照里，手杀的对局计时和 online 面板的随机等级每次都不同，偶尔会报 1 处差异；以“样式等价”的结果为准。
- 真机场景同时开很多个会让电脑过载，个别玩家会因此超时。建议一次不超过 6 个。
