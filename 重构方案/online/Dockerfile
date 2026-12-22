# 联机网关。Node 直接运行 TypeScript，不需要编译。
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-slim
ENV NODE_ENV=production PORT=8082
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json protocol.ts gateway.ts cli.ts ./
USER node
EXPOSE 8082
CMD ["node", "cli.ts"]
