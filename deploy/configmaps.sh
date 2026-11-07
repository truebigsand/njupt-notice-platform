#!/usr/bin/env bash
# 把宿主上的三个配置文件合并成一个 config.toml，生成 ConfigMap；配置内容本身不进 git。
# 在 node-b 上执行：bash deploy/configmaps.sh
set -euo pipefail
K=${K:-/var/lib/rancher/k3s/bin/k3s}
SRC=${SRC:-/var/lib/njupt/config}
OUT=${OUT:-/tmp/njupt-config}

python3 - "$SRC" "$OUT" <<'PY'
import sys
import tomllib
from pathlib import Path

src, out = Path(sys.argv[1]), Path(sys.argv[2])
merged: dict = {}
for name in ("console/config.toml", "notice/config.toml", "notice/config.local.toml"):
    path = src / name
    if not path.exists():
        continue
    for section, values in tomllib.load(path.open("rb")).items():
        if isinstance(values, dict):
            merged.setdefault(section, {}).update(values)
        else:
            merged[section] = values

def render(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'
    if isinstance(value, list):
        return "[" + ", ".join(render(item) for item in value) + "]"
    return str(value)

lines = []
for section, values in merged.items():
    if isinstance(values, dict):
        lines.append(f"[{section}]")
        lines.extend(f"{key} = {render(value)}" for key, value in values.items())
        lines.append("")
    else:
        lines.append(f"{section} = {render(values)}")
out.write_text("\n".join(lines).rstrip() + "\n")
print(f"merged {len(merged)} sections -> {out}")
PY

"$K" kubectl -n njupt create configmap njupt-config \
  --from-file=config.toml="$OUT" \
  --dry-run=client -o yaml | "$K" kubectl apply -f -

"$K" kubectl -n njupt get configmap njupt-config
