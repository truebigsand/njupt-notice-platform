#!/usr/bin/env bash
# 本机（Git Bash）执行：同步源码到 node-b → 构建镜像 → 推到两台 containerd → 下发清单。
# 用法：deploy/deploy.sh [--check]
#   --check 只跑前置检查（迁移、清单 dry-run），不构建不下发。
# 环境变量：NODE_A 默认 root@192.0.2.10，NODE_B 默认 root@192.0.2.20
set -euo pipefail
NODE_A=${NODE_A:-root@192.0.2.10}
NODE_B=${NODE_B:-root@192.0.2.20}
CTR_BM1=/var/lib/homelab/inputs/k3s
CTR_BM2=/var/lib/rancher/k3s/bin/k3s
cd "$(dirname "$0")/.."

TAG=$(git rev-parse --short HEAD)
CHECK=${1:-}
if [ -n "$(git status --porcelain)" ]; then
  echo "error: 工作区有未提交改动，镜像内容会与标签 $TAG 不一致，先提交再发布" >&2
  exit 1
fi

sync_src() {
  tar -czf - \
    --exclude='web/node_modules' --exclude='web/.next' --exclude='web/config' \
    --exclude='web/.env' --exclude='web/src/generated' --exclude='__pycache__' \
    web jobs notifier docker deploy \
    | ssh "$NODE_B" "rm -rf /root/njupt-build && mkdir -p /root/njupt-build && tar -xzf - -C /root/njupt-build"
}

if [ "$CHECK" = "--check" ]; then
  sync_src
  ssh "$NODE_B" "bash /root/njupt-build/deploy/apply.sh $TAG --check"
  exit 0
fi

# 只在代码真的变了时才重建镜像：只改清单或文档的发布，直接打新标签复用上一版内容。
CURRENT=$(ssh "$NODE_B" ". /root/njupt-build/deploy/kubeconfig.sh >/dev/null 2>&1 || true; $CTR_BM2 kubectl --kubeconfig /var/lib/rancher/k3s/server/cred/admin.kubeconfig -n njupt get deploy njupt-web -o jsonpath='{.spec.template.spec.containers[0].image}' 2>/dev/null | sed 's/.*://'")
NEED_BUILD=1
if [ -n "$CURRENT" ] && [ "$CURRENT" != "$TAG" ] && git cat-file -e "$CURRENT^{commit}" 2>/dev/null; then
  if ! git diff --name-only "$CURRENT" "$TAG" | grep -qE '^(web|jobs|notifier|docker)/'; then
    NEED_BUILD=0
  fi
fi

if [ "$NEED_BUILD" = "1" ]; then
  echo "== 构建镜像 $TAG"
  sync_src
  ssh "$NODE_B" "bash /root/njupt-build/deploy/build.sh $TAG"

  # 两个镜像都要推到两台节点：web 副本分居两机，worker/notifier/CronJob 也可能被调度过去。
  # 两台并行推，省一半时间；任一台失败就整体失败。
  push_one() {
    local host=$1 ctr=$2 image=$3
    ssh "$NODE_B" "docker save $image" | ssh "$host" "$ctr ctr -n k8s.io images import -"
    ssh "$host" "$ctr ctr -n k8s.io images ls -q | grep -qx 'docker.io/library/$image'"
  }
  for image in "njupt-web:$TAG" "njupt-worker:$TAG"; do
    push_one "$NODE_A" "$CTR_BM1" "$image" &
    push_one "$NODE_B" "$CTR_BM2" "$image" &
  done
  wait
else
  echo "== 代码与 $CURRENT 一致，复用镜像只打新标签 $TAG"
  for node in "$NODE_B|$CTR_BM2" "$NODE_A|$CTR_BM1"; do
    host=${node%%|*}
    ctr=${node##*|}
    for img in njupt-web njupt-worker; do
      ssh "$host" "$ctr ctr -n k8s.io images tag --force docker.io/library/$img:$CURRENT docker.io/library/$img:$TAG" >/dev/null
    done
  done
  sync_src
fi

# 清掉更早的镜像：只留当前与上一版，避免 containerd 里囤十几份同样的镜像
PREV=$(git rev-parse --short HEAD~1 2>/dev/null || echo "")
for node in "$NODE_B|$CTR_BM2" "$NODE_A|$CTR_BM1"; do
  host=${node%%|*}
  ctr=${node##*|}
  keep="$TAG"
  [ -n "$PREV" ] && keep="$TAG|$PREV"
  ssh "$host" "$ctr ctr -n k8s.io images ls -q 2>/dev/null | grep 'docker.io/library/njupt-' | grep -vE ':($keep)\$' | xargs -r -n1 $ctr ctr -n k8s.io images rm" >/dev/null 2>&1 || true
done

ssh "$NODE_B" "bash /root/njupt-build/deploy/apply.sh $TAG"
