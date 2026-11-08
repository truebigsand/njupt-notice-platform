"""配置：环境变量(.env) + config.toml（ConfigMap 提供的默认值）。

网页可改的 channels.* / reading.* 存在 app_settings 表，由 reload_settings() 覆盖到 CFG。
"""

from __future__ import annotations

import os
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# 部署时配置挂到 /config，用 NJUPT_CONFIG_DIR 指过去；不设时用项目目录（本地开发）
CONFIG_DIR = Path(os.environ.get("NJUPT_CONFIG_DIR") or ROOT)
TOML = CONFIG_DIR / "config.toml"
LOCAL = CONFIG_DIR / "config.local.toml"
ENV = ROOT / ".env"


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


_load_env(ENV)

with open(TOML, "rb") as f:
    CFG: dict = tomllib.load(f)

if LOCAL.exists():
    with open(LOCAL, "rb") as f:
        _merge(CFG, tomllib.load(f))


DB_DSN = {
    "host": os.environ.get("PGHOST", "127.0.0.1"),
    "port": int(os.environ.get("PGPORT", "5432")),
    "dbname": os.environ.get("PGDATABASE", "njupt"),
    "user": os.environ.get("PGUSER", ""),
    "password": os.environ.get("PGPASSWORD", ""),
}


def reload_settings() -> None:
    """app_settings 表里的覆盖值（网页可改）优先于 TOML；读不到就用默认值。"""
    try:
        import psycopg
    except Exception:
        return
    try:
        with psycopg.connect(
            host=DB_DSN["host"], port=DB_DSN["port"], dbname=DB_DSN["dbname"],
            user=DB_DSN["user"], password=DB_DSN["password"],
            connect_timeout=3, autocommit=True,
            target_session_attrs=os.environ.get("PGTARGETSESSIONATTRS", "read-write"),
        ) as conn, conn.cursor() as cur:
            cur.execute("SELECT key, value FROM app_settings")
            rows = cur.fetchall()
    except Exception:
        return
    for key, value in rows:
        section, _, name = key.partition(".")
        if not name:
            continue
        bag = CFG.get(section)
        if not isinstance(bag, dict):
            bag = CFG[section] = {}
        if key == "reading.sections":
            bag[name] = [x.strip() for x in re.split(r"[,\s]+", value) if x.strip()]
        elif key in ("channels.smtp_port", "channels.qq_default_uin"):
            try:
                bag[name] = int(float(value))
            except ValueError:
                bag[name] = 0
        else:
            bag[name] = value


reload_settings()
