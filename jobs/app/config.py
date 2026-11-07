"""配置：环境变量(.env) + config.toml（公开默认值） + config.local.toml（本机私有，网页可改）。

网页只改 config.local.toml，且逐行替换以保留注释、只写变化的键、写前备份 5 份。
"""

from __future__ import annotations

import os
import re
import shutil
import tomllib
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# 部署时配置集中在 /opt/njupt/config/<应用>，用 NJUPT_CONFIG_DIR 指过去；不设时用项目目录（本地开发）
CONFIG_DIR = Path(os.environ.get("NJUPT_CONFIG_DIR") or ROOT)
TOML = CONFIG_DIR / "config.toml"
LOCAL = CONFIG_DIR / "config.local.toml"
ENV = ROOT / ".env"
BACKUP_DIR = CONFIG_DIR / "backup"
_LINE_RE = re.compile(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$")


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


RAW_KEYS = {"reading.sections"}     # 写回时按 TOML 数组处理


def editable() -> dict[str, str]:
    """当前可网页编辑的键（只取一层，够用即可）。"""
    out: dict[str, str] = {}
    for section in ("channels", "reading"):
        for k, v in (CFG.get(section) or {}).items():
            if isinstance(v, list):
                out[f"{section}.{k}"] = ", ".join(str(x) for x in v)
            else:
                out[f"{section}.{k}"] = "" if v is None else str(v)
    return out


def _render_value(dotted: str, value: str) -> str:
    if dotted in RAW_KEYS:
        items = [x.strip() for x in re.split(r"[,\s]+", value) if x.strip()]
        return "[" + ", ".join(_quote(i) for i in items) + "]"
    return _quote(value)


def save_local(updates: dict[str, str]) -> dict:
    """把 updates（形如 {'channels.smtp_host': '...'}）写回 config.local.toml。

    逐行替换保留其余内容与注释；缺失的键追加到对应段落下；写前备份。返回变更摘要。
    """
    if not updates:
        return {"changed": [], "appended": [], "backup": None}

    text = LOCAL.read_text(encoding="utf-8") if LOCAL.exists() else "# 本机私有配置，不入库\n"
    lines = text.splitlines()
    changed: list[str] = []
    appended: list[str] = []
    missing: dict[str, list[str]] = {}

    for dotted, value in updates.items():
        section, key = dotted.split(".", 1)
        in_section = False
        replaced = False
        for i, line in enumerate(lines):
            stripped = line.strip()
            if stripped.startswith("[") and stripped.endswith("]"):
                in_section = stripped[1:-1].strip() == section
                continue
            m = _LINE_RE.match(line)
            if in_section and m and m.group(1) == key:
                if _unquote(m.group(2)) != value:
                    lines[i] = f"{key} = {_render_value(dotted, value)}"
                    changed.append(dotted)
                replaced = True
                break
        if not replaced:
            missing.setdefault(section, []).append(f"{key} = {_render_value(dotted, value)}")
            appended.append(dotted)

    for section, kv in missing.items():
        if f"[{section}]" in [l.strip() for l in lines]:
            for i, line in enumerate(lines):
                if line.strip() == f"[{section}]":
                    lines[i + 1 : i + 1] = kv
                    break
        else:
            lines += ["", f"[{section}]"] + kv

    backup = None
    if LOCAL.exists():
        BACKUP_DIR.mkdir(exist_ok=True)
        backup = BACKUP_DIR / f"config.local.toml.{datetime.now():%Y%m%d-%H%M%S}"
        shutil.copy2(LOCAL, backup)
        olds = sorted(BACKUP_DIR.glob("config.local.toml.*"))
        for old in olds[:-5]:
            old.unlink(missing_ok=True)

    LOCAL.write_text("\n".join(lines) + "\n", encoding="utf-8")
    os.chmod(LOCAL, 0o600)

    # 让本次进程内立即生效
    if LOCAL.exists():
        with open(LOCAL, "rb") as f:
            _merge(CFG, tomllib.load(f))
    return {"changed": changed, "appended": appended,
            "backup": str(backup) if backup else None}


def _quote(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _unquote(raw: str) -> str:
    raw = raw.split("#", 1)[0].strip() if not raw.strip().startswith('"') else raw.strip()
    if len(raw) >= 2 and raw[0] == raw[-1] == '"':
        return raw[1:-1].replace('\\"', '"').replace("\\\\", "\\")
    return raw


def secret(key: str, default: str = "") -> str:
    """敏感值：优先环境变量，其次 config.local.toml。"""
    return os.environ.get(key) or str(CFG.get("secrets", {}).get(key) or default)


def reload_local() -> None:
    """重新读一遍 config.local.toml。

    网页保存是进程内改的（save_local 会顺手合并），但 tools/setpass.py 是另一个进程，
    运行中的服务不会自动看到新口令，所以校验口令前先读盘。
    """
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
    """settings 表里的覆盖值（网页可改）优先于 TOML；读不到就用默认值。"""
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
