#!/usr/bin/env python3
"""把旧 config.local.toml 里的 channels.* / reading.* 写进 settings 表。

用法（在 node-b 上）：
    python3 deploy/seed-settings.py /var/lib/njupt/config/console/config.local.toml
"""

import subprocess
import sys
import tomllib
from pathlib import Path

path = Path(sys.argv[1] if len(sys.argv) > 1 else "/var/lib/njupt/config/console/config.local.toml")
cfg = tomllib.load(path.open("rb"))


def quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


rows: list[tuple[str, str]] = []
for section in ("channels", "reading"):
    for key, value in (cfg.get(section) or {}).items():
        if isinstance(value, list):
            text = ", ".join(str(item) for item in value)
        elif isinstance(value, bool):
            text = "true" if value else "false"
        else:
            text = str(value)
        rows.append((f"{section}.{key}", text))

sql = "".join(
    f"INSERT INTO settings (key, value, updated_at) VALUES ({quote(key)}, {quote(value)}, now()) "
    f"ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();\n"
    for key, value in rows
)

subprocess.run(
    ["sudo", "-u", "root", "psql", "-U", "root", "-p", "5432", "-d", "njupt", "-q", "-v", "ON_ERROR_STOP=1"],
    input=sql.encode(),
    check=True,
)
print(f"seeded {len(rows)} keys")
