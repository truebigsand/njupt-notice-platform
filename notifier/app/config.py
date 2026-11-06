"""配置：config.toml（公开默认值）+ config.local.toml（部署私有值）+ .env。

部署时用 NJUPT_CONFIG_DIR 指向配置目录，容器里其余凭据都走环境变量。
"""

import os
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = Path(os.environ.get("NJUPT_CONFIG_DIR") or ROOT)


def _load_env(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())


def _merge(base: dict, over: dict) -> None:
    for k, v in over.items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            _merge(base[k], v)
        else:
            base[k] = v


_load_env(ROOT / ".env")

with open(CONFIG_DIR / "config.toml", "rb") as f:
    CFG = tomllib.load(f)

if (CONFIG_DIR / "config.local.toml").exists():
    with open(CONFIG_DIR / "config.local.toml", "rb") as f:
        _merge(CFG, tomllib.load(f))
