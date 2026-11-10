"""数据库访问：只连控制台自己的库。"""

from __future__ import annotations

import os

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
        target_session_attrs=os.environ.get("PGTARGETSESSIONATTRS", "read-write"),
        options="-c timezone=Asia/Shanghai",
        row_factory=dict_row,
    )


def beat(conn, hid: int, source: str, note: str = "") -> None:
    """心跳：同一 id 一行，控制台直接读表就能看出谁在跑。"""
    with conn.cursor() as cur:
        cur.execute(
            """INSERT INTO collector_heartbeats (id, source, last_seen_at, connected, note)
               VALUES (%s, %s, now(), true, %s)
               ON CONFLICT (id) DO UPDATE
                  SET source = EXCLUDED.source, last_seen_at = now(),
                      connected = true, note = EXCLUDED.note""",
            (hid, source, note[:200]),
        )


def event(level: str, source: str, message: str) -> None:
    """记一条事件；失败不影响主流程，但要留下痕迹。"""
    try:
        with connect() as c, c.cursor() as cur:
            cur.execute("INSERT INTO system_events (level, source, message) VALUES (%s,%s,%s)",
                        (level, source, message[:2000]))
    except Exception as e:
        print(f"[event] 记事件失败 {type(e).__name__}: {e}", flush=True)
