# 后台镜像：读报 / 监测 / 通知循环 / 任务 worker（不含 Next）
# 构建上下文是仓库根目录：docker build -f docker/worker.Dockerfile -t njupt-worker:<tag> .
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# 钉版本：websockets 的 additional_headers 与 psycopg 的 target_session_attrs 都不能随便跨大版本
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-cache-dir \
      httpx==0.28.1 \
      "psycopg[binary]==3.2.10" \
      websockets==15.0.1

WORKDIR /app
COPY jobs ./jobs
COPY notifier ./notifier

USER 1000
