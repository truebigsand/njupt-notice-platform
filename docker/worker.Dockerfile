# 后台镜像：采集端 / 读报 / 探活 / 通知循环 / 任务 worker（不含 Next）
# 构建上下文是仓库根目录：docker build -f docker/worker.Dockerfile -t njupt-worker:<tag> .
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/py

# 钉版本：websockets 的 additional_headers 与 psycopg 的 target_session_attrs 都不能随便跨大版本
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-cache-dir \
      httpx==0.28.1 \
      "psycopg[binary]==3.2.10" \
      websockets==15.0.1 \
      "pypdf>=6.20.0"

WORKDIR /app
COPY py ./py

USER 1000
