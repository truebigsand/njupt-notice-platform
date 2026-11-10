#!/usr/bin/env bash
# 在 node-b 上把清单里的镜像标签替换成指定版本并下发。
# 用法：apply.sh <tag>
set -euo pipefail
TAG=${1:?usage: apply.sh <tag>}
K=/var/lib/rancher/k3s/bin/k3s

cd "$(dirname "$0")/.."
. deploy/kubeconfig.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for f in deploy/k8s/*.yaml; do
  case "$(basename "$f")" in
    20-secret.example.yaml) continue ;;
  esac
  sed -e "s|njupt-web:REPLACE|njupt-web:$TAG|g" \
      -e "s|njupt-worker:REPLACE|njupt-worker:$TAG|g" "$f" > "$tmp/$(basename "$f")"
done

"$K" kubectl apply -f "$tmp"
"$K" kubectl -n njupt rollout status deploy/njupt-web --timeout=180s
"$K" kubectl -n njupt rollout status deploy/njupt-worker --timeout=120s
"$K" kubectl -n njupt rollout status deploy/njupt-notifier --timeout=120s
"$K" kubectl -n njupt get pods -o wide
