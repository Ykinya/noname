# 无名杀（联机修复版）

在 [无名杀 noname](https://github.com/libnoname/noname) 1.11.6.2 和十周年 UI 1.5.2 的基础上修改，重点是联机断线恢复、十周年 UI 的结算正确性和一键部署。**这不是官方版本**，问题请不要反馈给原作者。

## 版本

| 名称 | 内容 |
|---|---|
| `main` | 正式版本，镜像由它构建 |
| `refactor` | 开发用，改好并测试过再合并到 `main` |
| 标签 `original` | 修改前的原始代码，便于对照 |

## 主要改动

- 断线后自动恢复，回到原座位继续；房主断线时其他人原地等待。
- 房主广播只上传一次并压缩，8 人局上传量约为原来的 1/20。
- 十周年 UI 只负责画面，结算交还引擎；修复多处单机和联机缺陷。
- 一个 Docker 镜像包含网页、文件服务和联机网关；另有 VPS 安装与回滚脚本。

完整清单见 [汇总.md](汇总.md)，设计见 [重构方案.md](重构方案/重构方案.md)，部署和回滚见 [运维说明.md](重构方案/运维说明.md)。

## 安装

需要先装好 [Docker](https://docs.docker.com/get-started/get-docker/)，并留出约 3 GB 空间。新建一个空文件夹，在里面打开终端，运行：

```bash
docker run --rm -it --user 0 -v "${PWD}:/install" makotokids/noname setup
```

```bash
docker compose up -d
```

第一条是安装向导：问三个问题（域名、端口、登录密码，都可以直接回车），然后从官方发布页下载图片、音频和字体，约 1.3 GB。第二条启动游戏，之后用 Edge 或 Chrome 打开它提示的网址。Windows 请用 PowerShell，不要用 cmd。

- **只在局域网玩**：全部回车就行。
- **让外网的朋友来玩**：需要一个解析到这台服务器的域名，并放行 80 和 443 端口，HTTPS 证书会自动申请。公网上建议设置密码。
- **下载太慢**：可以自己从[官方发布页](https://github.com/libnoname/noname/releases/tag/v1.11.6.2)下载 `noname.full.zip`，放进那个文件夹，再运行向导。
- **停止**：`docker compose down`。**更新**：`docker compose pull`，再 `docker compose up -d`。

仓库和镜像**不含图片、音频和字体**，由安装向导从无名杀官方发布页和十周年 UI 作者的仓库下载，并核对内容。

## 许可

[GPL-3.0](noname/LICENSE)，与上游一致。请遵守上游的要求，不要用于商业用途。各扩展的版权归原作者，许可证在各自目录内。
