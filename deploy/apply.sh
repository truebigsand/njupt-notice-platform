#!/usr/bin/env bash
# 在 node-b 上把清单里的镜像标签替换成指定版本并下发。
# 用法：apply.sh <tag> [--check]
#   --check 只做前置检查（迁移是否都已应用、清单能否通过 dry-run），不下发。
set -euo pipefail
TAG=${1:?usage: apply.sh <tag> [--check]}
CHECK_ONLY=${2:-}
K=/var/lib/rancher/k3s/bin/k3s

cd "$(dirname "$0")/.."
. deploy/kubeconfig.sh

# 迁移没跑完就发版，运行期会 500。这里直接查 _prisma_migrations，不依赖容器里的 prisma CLI。
DSN=$(grep -E '^DATABASE_URL=' /opt/njupt/config/njupt.env | cut -d= -f2-)
applied=$(psql "$DSN" -qAtc "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL")
pending=""
shopt -s nullglob
for d in web/prisma/migrations/*/; do
  [ -d "$d" ] || continue
  name=$(basename "$d")
  printf '%s\n' "$applied" | grep -qxF -- "$name" || pending="$pending $name"
done
shopt -u nullglob
if [ -n "$pending" ]; then
  echo "error: 数据库还有未应用的迁移:$pending" >&2
  echo "先在 web/ 里跑 npx prisma migrate deploy，再发布" >&2
  exit 1
fi
echo "migrations: $(printf '%s\n' "$applied" | grep -c .) 个已全部应用"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for f in deploy/k8s/*.yaml; do
  case "$(basename "$f")" in
    20-secret.example.yaml) continue ;;
  esac
  sed -e "s|njupt-web:REPLACE|njupt-web:$TAG|g" \
      -e "s|njupt-worker:REPLACE|njupt-worker:$TAG|g" "$f" > "$tmp/$(basename "$f")"
done

if [ "$CHECK_ONLY" = "--check" ]; then
  "$K" kubectl -n njupt get secret njupt-env >/dev/null 2>&1 \
    || { echo "error: Secret njupt-env 不存在，Pod 起不来" >&2; exit 1; }
  "$K" kubectl -n njupt get configmap njupt-config >/dev/null 2>&1 \
    || { echo "error: ConfigMap njupt-config 不存在" >&2; exit 1; }
  "$K" kubectl apply --dry-run=server -f "$tmp" >/dev/null
  echo "manifests: dry-run 通过"
  exit 0
fi

"$K" kubectl apply -f "$tmp"

# 三个 deployment 并行等：串行的话每个都要等满一轮，加起来多花两分钟
pids=()
for d in web worker notifier; do
  "$K" kubectl -n njupt rollout status "deploy/njupt-$d" --timeout=180s &
  pids+=($!)
done
fail=0
for p in "${pids[@]}"; do
  wait "$p" || fail=1
done
[ "$fail" = "0" ] || { echo "error: 有 deployment 没能在超时内就绪" >&2; exit 1; }

"$K" kubectl -n njupt get pods -o wide
