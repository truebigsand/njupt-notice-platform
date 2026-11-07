#!/usr/bin/env bash
# 把 /opt/njupt/config/config.toml 同步成 ConfigMap；配置内容本身不进 git。
# 在 node-b 上执行：bash deploy/configmaps.sh
set -euo pipefail
K=${K:-/var/lib/rancher/k3s/bin/k3s}
SRC=${SRC:-/opt/njupt/config/config.toml}

"$K" kubectl -n njupt create configmap njupt-config \
  --from-file=config.toml="$SRC" \
  --dry-run=client -o yaml | "$K" kubectl apply -f -

"$K" kubectl -n njupt get configmap njupt-config
