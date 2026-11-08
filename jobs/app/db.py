"""数据库访问：只连控制台自己的库。"""

from __future__ import annotations

import psycopg
from psycopg.rows import dict_row

from .config import DB_DSN


def connect() -> psycopg.Connection:
    return psycopg.connect(
        host=DB_DSN["host"],
        port=DB_DSN["port"],
        dbname=DB_DSN["dbname"],
        user=DB_DSN["user"],
        password=DB_DSN["password"],
        autocommit=True,
        connect_timeout=15,
        target_session_attrs="read-write",
        options="-c timezone=Asia/Shanghai",
        row_factory=dict_row,
    )


def event(level: str, source: str, message: str) -> None:
    """记一条事件；失败不影响主流程。"""
    try:
        with connect() as c, c.cursor() as cur:
            cur.execute("INSERT INTO system_events (level, source, message) VALUES (%s,%s,%s)",
                        (level, source, message[:2000]))
    except Exception:
        pass
