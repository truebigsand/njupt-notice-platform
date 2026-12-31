#!/usr/bin/env bash
# 本机（Git Bash）执行：同步源码到构建节点 → 构建镜像 → 分发到两台 containerd → 下发清单。
# 用法：deploy/deploy.sh [--check]
#   --check 只跑前置检查（迁移、清单 dry-run），不构建不下发。
# 环境变量：通过 deploy/.env.local 或环境提供 NODE_A（从库节点）与 NODE_B（构建/主库节点）的 SSH 目标，
# 例如 NODE_A=root@192.0.2.10 NODE_B=root@192.0.2.20。
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f deploy/.env.local ] && . deploy/.env.local
NODE_A=${NODE_A:?请先通过环境变量或 deploy/.env.local 设置 NODE_A（从库节点 SSH 地址）}
NODE_B=${NODE_B:?请先通过环境变量或 deploy/.env.local 设置 NODE_B（构建节点 SSH 地址）}
# 两台节点上 k3s 已装成系统级（/usr/local/bin/k3s，kubectl 与 ctr 都是它的软链），
# 不再用仓库外那份按日期打包的副本。
CTR_NODE_A=${CTR_NODE_A:-/usr/local/bin/k3s}
CTR_NODE_B=${CTR_NODE_B:-/usr/local/bin/k3s}

TAG=$(git rev-parse --short HEAD)
CHECK=${1:-}
if [ -n "$(git status --porcelain)" ]; then
  echo "error: 工作区有未提交改动，镜像内容会与标签 $TAG 不一致，先提交再发布" >&2
  exit 1
fi

sync_src() {
  tar -czf - \
    --exclude='web/node_modules' --exclude='web/.next' --exclude='web/config' \
    --exclude='web/.env' --exclude='web/.env.local' --exclude='web/src/generated' \
    --exclude='web/tsconfig.tsbuildinfo' --exclude='__pycache__' --exclude='*.pyc' \
    web py docker deploy .dockerignore \
    | ssh "$NODE_B" "rm -rf /root/njupt-build && mkdir -p /root/njupt-build && tar -xzf - -C /root/njupt-build"
}

# 迁移与清单的检查放在最前面：有问题就立刻停，不白跑一次构建和全量分发
sync_src

# 迁移在本机跑：构建节点上没有 prisma CLI，web 镜像是 standalone，容器里也没有。
# 用 migrator 身份连库（DSN 只在构建节点上），跑完再让 apply.sh 复核一遍。
if [ "$CHECK" != "--check" ]; then
  echo "== 应用数据库迁移"
  MIGRATE_DSN=$(ssh "$NODE_B" "grep -m1 '^DATABASE_URL_MIGRATE=' /opt/njupt/config/njupt.env | cut -d= -f2-")
  MIGRATE_DSN=${MIGRATE_DSN%\"}
  MIGRATE_DSN=${MIGRATE_DSN#\"}
  ( cd web && DATABASE_URL="$MIGRATE_DSN" npx --no-install prisma migrate deploy )
fi

ssh "$NODE_B" "bash /root/njupt-build/deploy/apply.sh $TAG --check"
if [ "$CHECK" = "--check" ]; then
  exit 0
fi

# 只在代码真的变了时才重建镜像：只改清单或文档的发布，直接打新标签复用上一版内容
CURRENT=$(ssh "$NODE_B" ". /root/njupt-build/deploy/kubeconfig.sh >/dev/null 2>&1 || true; kubectl -n njupt get deploy njupt-web -o jsonpath='{.spec.template.spec.containers[0].image}' 2>/dev/null | sed 's/.*://'")
NEED_BUILD=1
if [ -n "$CURRENT" ] && git cat-file -e "$CURRENT^{commit}" 2>/dev/null; then
  if [ "$CURRENT" = "$TAG" ]; then
    NEED_BUILD=0
  elif ! git diff --name-only "$CURRENT" "$TAG" | grep -qE '^(web|py|docker)/|^\.dockerignore$'; then
    NEED_BUILD=0
  fi
fi

if [ "$NEED_BUILD" = "1" ]; then
  echo "== 构建镜像 $TAG"
  ssh "$NODE_B" "bash /root/njupt-build/deploy/build.sh $TAG"
else
  echo "== 代码与 $CURRENT 一致，沿用镜像 $CURRENT，不重新打标签"
fi

# 镜像分发：构建节点本机直接导入（不过网络），另一台由构建节点直传并压缩。
# 从本机中转时 463MB 只有约 2.8MB/s，两台各传一遍要八分钟；直传加压缩实测 23 秒。
if [ "$NEED_BUILD" = "1" ]; then
  for img in njupt-web njupt-worker; do
    ssh "$NODE_B" "docker save $img:$TAG | $CTR_NODE_B ctr -n k8s.io images import -" >/dev/null
    ssh "$NODE_B" "docker save $img:$TAG | zstd -3 -T0 | ssh -o BatchMode=yes $NODE_A 'zstd -d | $CTR_NODE_A ctr -n k8s.io images import -'" >/dev/null
  done
  DEPLOY_TAG=$TAG
else
  # 内容没变就不换镜像标签：换了会让两个 deployment 全部重新滚动，白白多等几分钟
  DEPLOY_TAG=$CURRENT
fi

# 分发结果必须逐台确认：漏一台就会在该节点上 ImagePullBackOff，副本直接掉一半
missing=""
for node in "$NODE_B|$CTR_NODE_B" "$NODE_A|$CTR_NODE_A"; do
  host=${node%%|*}
  ctr=${node##*|}
  for img in njupt-web njupt-worker; do
    ssh "$host" "$ctr ctr -n k8s.io images ls -q | grep -qxF 'docker.io/library/$img:$DEPLOY_TAG'" \
      || missing="$missing $host:$img"
  done
done
if [ -n "$missing" ]; then
  echo "error: 这些节点缺镜像，先补齐再下发:$missing" >&2
  exit 1
fi

# 清掉更早的镜像：containerd 与 docker 两侧都只留当前与上一版
PREV=$(git rev-parse --short HEAD~1 2>/dev/null || echo "")
KEEP="$DEPLOY_TAG"
[ -n "$PREV" ] && KEEP="$DEPLOY_TAG|$PREV"
for node in "$NODE_B|$CTR_NODE_B" "$NODE_A|$CTR_NODE_A"; do
  host=${node%%|*}
  ctr=${node##*|}
  ssh "$host" "$ctr ctr -n k8s.io images ls -q 2>/dev/null | grep 'docker.io/library/njupt-' | grep -vE ':($KEEP)\$' | xargs -r -n1 $ctr ctr -n k8s.io images rm" >/dev/null 2>&1 || true
done
ssh "$NODE_B" "docker images --format '{{.Repository}}:{{.Tag}}' | grep '^njupt-' | grep -vE ':($KEEP)\$' | xargs -r docker image rm -f" >/dev/null 2>&1 || true

ssh "$NODE_B" "bash /root/njupt-build/deploy/apply.sh $DEPLOY_TAG"
