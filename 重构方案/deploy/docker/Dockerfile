# 无名杀（重构版）：入口、文件服务、联机网关在同一个镜像里。不含图片、音频、字体。
# 在仓库根目录构建：docker build -f 重构方案/deploy/docker/Dockerfile -t noname .
FROM node:24-slim AS release
WORKDIR /src
COPY noname ./noname
COPY 重构方案/online ./重构方案/online
COPY 重构方案/deploy ./重构方案/deploy
ARG VERSION=dev
RUN node 重构方案/deploy/release.mjs /release "$VERSION"

# 普通 cp 会去掉文件上的特权标记；带着它在受限容器里无法启动
FROM caddy:2-alpine AS caddy
RUN cp /usr/bin/caddy /caddy

FROM node:24-slim
# 安装向导写进 .env 的镜像名
ARG IMAGE_NAME=noname:local
ENV NODE_ENV=production XDG_DATA_HOME=/data XDG_CONFIG_HOME=/config NONAME_IMAGE=$IMAGE_NAME
COPY --from=caddy /caddy /usr/bin/caddy
COPY --from=release /release/www /srv/www
COPY --from=release /release/app /srv/app
COPY noname/LICENSE /srv/LICENSE
COPY 重构方案/deploy/docker/Caddyfile /etc/caddy/Caddyfile
COPY 重构方案/deploy/docker/start.mjs 重构方案/deploy/docker/setup.mjs /srv/
RUN printf '#!/bin/sh\nexec node /srv/setup.mjs "$@"\n' >/usr/local/bin/setup && printf '#!/bin/sh\nACCOUNTS_DB="${ACCOUNTS_DB:-/data/accounts/accounts.db}" exec node /srv/app/online/accounts-cli.ts admin "$@"\n' >/usr/local/bin/admin && chmod 755 /usr/local/bin/setup /usr/local/bin/admin && mkdir -p /data /config /srv/media /srv/webp && chown node:node /data /config
USER node
EXPOSE 8080 8443 8443/udp
VOLUME ["/data", "/config"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD ["node", "-e", "Promise.all([8124,8082,8079].map(p=>fetch(`http://127.0.0.1:${p}/healthz`).then(r=>{if(!r.ok)throw 0}))).catch(()=>process.exit(1))"]
CMD ["node", "/srv/start.mjs"]
