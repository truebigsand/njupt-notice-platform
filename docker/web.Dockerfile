# 站点镜像：Next standalone（不含 Python）；后台任务在 njupt-worker 镜像里
# 构建上下文是仓库根目录，构建命令：
#   docker build -f docker/web.Dockerfile -t njupt-web:<tag> .
# 配置与凭据都不进镜像：配置走 ConfigMap，其余走环境变量。

FROM node:24-bookworm-slim AS deps
WORKDIR /src
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

FROM deps AS build
# 查询引擎从 binaries.prisma.sh 下，构建机连不上这个域名，走国内镜像；
# 换回官方源就带 --build-arg PRISMA_ENGINES_MIRROR= 构建
ARG PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma
COPY web/ ./
RUN --mount=type=cache,target=/src/.next/cache \
    PRISMA_ENGINES_MIRROR=$PRISMA_ENGINES_MIRROR ./node_modules/.bin/prisma generate && npm run build

FROM node:24-bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --chown=node:node --from=build /src/.next/standalone ./web
COPY --chown=node:node --from=build /src/.next/static ./web/.next/static
COPY --chown=node:node --from=build /src/public ./web/public

ENV NODE_ENV=production \
    PORT=8100 \
    HOSTNAME=0.0.0.0

USER node
WORKDIR /app/web
EXPOSE 8100
CMD ["node", "server.js"]
