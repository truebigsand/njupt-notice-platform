#!/usr/bin/env bash
# 本机（Git Bash）执行：同步源码到 node-b → 构建镜像 → 下发清单。
# 用法：deploy/deploy.sh
# 环境变量：NODE_B 默认 root@192.0.2.20
set -euo pipefail
NODE_B=${NODE_B:-root@192.0.2.20}
cd "$(dirname "$0")/.."

TAG=$(git rev-parse --short HEAD)
if [ -n "$(git status --porcelain)" ]; then
  echo "warning: 工作区有未提交改动，镜像标签仍是 $TAG"
fi

tar -czf - \
  --exclude='web/node_modules' --exclude='web/.next' --exclude='web/config' \
  --exclude='web/.env' --exclude='web/src/generated' --exclude='__pycache__' \
  web jobs notifier docker deploy \
  | ssh "$NODE_B" "rm -rf /root/njupt-build && mkdir -p /root/njupt-build && tar -xzf - -C /root/njupt-build"

ssh "$NODE_B" "bash /root/njupt-build/deploy/build.sh $TAG"
ssh "$NODE_B" "bash /root/njupt-build/deploy/apply.sh $TAG"
