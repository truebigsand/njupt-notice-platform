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


def reload_settings() -> None:
    """app_settings 里网页可改的值覆盖到 CFG；读不到就保持 TOML 的值。"""
    try:
        import psycopg
        from psycopg.rows import dict_row
    except Exception:
        return
    try:
        with psycopg.connect(
            host=os.environ.get("PGHOST", "127.0.0.1"),
            port=int(os.environ.get("PGPORT", "5432")),
            dbname=os.environ.get("PGDATABASE", "njupt"),
            user=os.environ.get("PGUSER", ""),
            password=os.environ.get("PGPASSWORD", ""),
            connect_timeout=5, autocommit=True, row_factory=dict_row,
            target_session_attrs=os.environ.get("PGTARGETSESSIONATTRS", "read-write"),
        ) as conn, conn.cursor() as cur:
            cur.execute("SELECT key, value FROM app_settings")
            rows = cur.fetchall()
    except Exception:
        return
    for row in rows:
        section, _, name = row["key"].partition(".")
        if not name:
            continue
        bag = CFG.get(section)
        if not isinstance(bag, dict):
            bag = CFG[section] = {}
        value = row["value"]
        if row["key"] == "reading.sections":
            bag[name] = [x.strip() for x in value.replace("，", ",").split(",") if x.strip()]
        elif row["key"] in ("channels.smtp_port", "channels.qq_default_uin"):
            try:
                bag[name] = int(float(value))
            except ValueError:
                bag[name] = 0
        else:
            bag[name] = value


reload_settings()
