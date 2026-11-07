#!/usr/bin/env bash
# 本机（Git Bash）执行：同步源码到 node-b → 构建镜像 → 推到两台 containerd → 下发清单。
# 用法：deploy/deploy.sh
# 环境变量：NODE_A 默认 root@192.0.2.10，NODE_B 默认 root@192.0.2.20
set -euo pipefail
NODE_A=${NODE_A:-root@192.0.2.10}
NODE_B=${NODE_B:-root@192.0.2.20}
CTR_BM1=/var/lib/homelab/inputs/k3s
CTR_BM2=/var/lib/rancher/k3s/bin/k3s
cd "$(dirname "$0")/.."

TAG=$(git rev-parse --short HEAD)
IMAGE="njupt-web:$TAG"
if [ -n "$(git status --porcelain)" ]; then
  echo "warning: 工作区有未提交改动，镜像标签仍是 $TAG"
fi

tar -czf - \
  --exclude='web/node_modules' --exclude='web/.next' --exclude='web/config' \
  --exclude='web/.env' --exclude='web/src/generated' --exclude='__pycache__' \
  web jobs notifier docker deploy \
  | ssh "$NODE_B" "rm -rf /root/njupt-build && mkdir -p /root/njupt-build && tar -xzf - -C /root/njupt-build"

ssh "$NODE_B" "bash /root/njupt-build/deploy/build.sh $TAG"

# 两个副本会分别落在两台节点上，镜像必须两边都有
ssh "$NODE_B" "docker save $IMAGE" | ssh "$NODE_A" "$CTR_BM1 ctr -n k8s.io images import -"
ssh "$NODE_B" "$CTR_BM2 ctr -n k8s.io images ls -q | grep -qx 'docker.io/library/$IMAGE'"
ssh "$NODE_A" "$CTR_BM1 ctr -n k8s.io images ls -q | grep -qx 'docker.io/library/$IMAGE'"

ssh "$NODE_B" "bash /root/njupt-build/deploy/apply.sh $TAG"
