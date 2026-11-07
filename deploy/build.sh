#!/usr/bin/env bash
# 在 node-b 上构建两个镜像并导入 k3s 的 containerd。
# 用法：build.sh <tag> [源码目录]
set -euo pipefail
TAG=${1:?usage: build.sh <tag> [src]}
SRC=${2:-/root/njupt-build}
K=/var/lib/rancher/k3s/bin/k3s

cd "$SRC"
docker build -f docker/web.Dockerfile -t "njupt-web:$TAG" .
docker build -f docker/worker.Dockerfile -t "njupt-worker:$TAG" .
for image in "njupt-web:$TAG" "njupt-worker:$TAG"; do
  docker save "$image" | "$K" ctr -n k8s.io images import -
  echo "image $image imported"
done
