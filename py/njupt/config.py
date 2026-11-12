"""配置：config.toml（公开默认值）+ config.local.toml（部署私有值）+ 环境变量。

部署时用 NJUPT_CONFIG_DIR 指向配置目录；容器里其余凭据走环境变量。
"""

from __future__ import annotations

import os
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = Path(os.environ.get("NJUPT_CONFIG_DIR") or ROOT)
TOML = CONFIG_DIR / "config.toml"
LOCAL = CONFIG_DIR / "config.local.toml"
# .env 跟着配置目录走：本地开发放在配置目录里，容器里没有这个文件，凭据全从环境变量来
ENV = CONFIG_DIR / ".env"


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

if not TOML.exists():
    raise SystemExit(
        f"找不到配置文件 {TOML}\n"
        f"用 NJUPT_CONFIG_DIR 指向含 config.toml 的目录（当前指向 {CONFIG_DIR}）"
    )

with open(TOML, "rb") as f:
    CFG: dict = tomllib.load(f)


def section(name: str) -> dict:
    """取一个必需配置节；缺了就立刻停，而不是等每条消息都失败才看出来。"""
    got = CFG.get(name)
    if not isinstance(got, dict):
        raise SystemExit(f"配置缺少 [{name}] 节，检查 {TOML}")
    return got

# 本机私有配置：邮箱、账号、看板地址这类个人值放这里覆盖上面的默认值，该文件不入库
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
    """settings 表里网页可改的值覆盖到 CFG；读不到就保持 TOML 的值。"""
    try:
        import psycopg
    except Exception:
        return
    try:
        with psycopg.connect(
            host=DB_DSN["host"], port=DB_DSN["port"], dbname=DB_DSN["dbname"],
            user=DB_DSN["user"], password=DB_DSN["password"],
            connect_timeout=5, autocommit=True,
            target_session_attrs=os.environ.get("PGTARGETSESSIONATTRS", "read-write"),
        ) as conn, conn.cursor() as cur:
            cur.execute("SELECT key, value FROM settings")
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
