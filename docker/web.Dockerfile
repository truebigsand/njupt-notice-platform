# 单镜像：Next standalone + Python 运行时（读报/监测/通知循环共用）
# 构建上下文是仓库根目录，构建命令：
#   docker build -f docker/web.Dockerfile -t njupt-web:<tag> .
# 配置与凭据都不进镜像：站点配置走挂载的卷，其余走环境变量。

FROM node:24-bookworm-slim AS deps
WORKDIR /src
COPY web/package.json web/package-lock.json ./
RUN npm ci

FROM deps AS build
COPY web/ ./
RUN npx prisma generate --schema prisma/console/schema.prisma \
 && npx prisma generate --schema prisma/notice/schema.prisma \
 && npm run build

FROM node:24-bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip \
 && pip3 install --no-cache-dir --break-system-packages httpx "psycopg[binary]" websockets \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=build /src/.next/standalone ./web
COPY --from=build /src/.next/static ./web/.next/static
COPY --from=build /src/public ./web/public
COPY jobs ./jobs
COPY notifier ./notifier
RUN chown -R node:node /app/web

ENV NODE_ENV=production \
    PORT=8100 \
    HOSTNAME=0.0.0.0 \
    JOBS_PYTHON=python3 \
    JOBS_DIR=/app/jobs \
    PYTHONDONTWRITEBYTECODE=1

USER node
WORKDIR /app/web
EXPOSE 8100
CMD ["node", "server.js"]
