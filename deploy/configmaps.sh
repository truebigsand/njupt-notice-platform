#!/usr/bin/env bash
# 从宿主上的配置文件生成 ConfigMap；配置内容本身不进 git。
# 在 node-b 上执行：bash deploy/configmaps.sh
set -euo pipefail
K=${K:-/var/lib/rancher/k3s/bin/k3s}
SRC=${SRC:-/var/lib/njupt/config}

"$K" kubectl -n njupt create configmap njupt-console-config \
  --from-file=config.toml="$SRC/console/config.toml" \
  --dry-run=client -o yaml | "$K" kubectl apply -f -

"$K" kubectl -n njupt create configmap njupt-notice-config \
  --from-file=config.toml="$SRC/notice/config.toml" \
  --from-file=config.local.toml="$SRC/notice/config.local.toml" \
  --dry-run=client -o yaml | "$K" kubectl apply -f -

"$K" kubectl -n njupt get configmap njupt-console-config njupt-notice-config
