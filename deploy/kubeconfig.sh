#!/usr/bin/env bash
# 统一找可用的 kubeconfig：k3s 已装成系统级（/usr/local/bin/k3s），默认用
# /etc/rancher/k3s/k3s.yaml；读不到就退回旧数据目录里的 admin.kubeconfig。被其它脚本 source。
K=${K:-k3s}
K3S_DATA_DIR=${K3S_DATA_DIR:-/var/lib/rancher/k3s}

resolve_kubeconfig() {
  local candidate
  for candidate in /etc/rancher/k3s/k3s.yaml "$K3S_DATA_DIR/server/cred/admin.kubeconfig"; do
    if [ -r "$candidate" ] && "$K" kubectl --kubeconfig "$candidate" get nodes >/dev/null 2>&1; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  echo "找不到可用的 kubeconfig：/etc/rancher/k3s/k3s.yaml 与 $K3S_DATA_DIR/server/cred/admin.kubeconfig 都连不上" >&2
  return 1
}

if [ -z "${KUBECONFIG:-}" ]; then
  export KUBECONFIG="$(resolve_kubeconfig)"
fi
