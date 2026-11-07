# 后台镜像：读报 / 监测 / 通知循环 / 任务 worker（不含 Next）
# 构建上下文是仓库根目录：docker build -f docker/worker.Dockerfile -t njupt-worker:<tag> .
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN pip install --no-cache-dir httpx "psycopg[binary]" websockets

WORKDIR /app
COPY jobs ./jobs
COPY notifier ./notifier

USER 1000
