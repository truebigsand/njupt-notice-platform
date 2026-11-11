"""数据库访问：连接、心跳、事件。业务查询留在各自模块里。"""

from __future__ import annotations

import os

import psycopg
from psycopg.rows import dict_row

from .config import DB_DSN

JOB_CHANNEL = "njupt_job"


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


def beat(conn, hid: int, source: str, bot_uin=None, connected: bool = False, note: str = "") -> None:
    """心跳：同一 id 一行，控制台直接读表就能看出谁在跑。

    connected=False 时记下从什么时候开始断的，恢复后清空——断线时长要靠它算。
    """
    with conn.cursor() as cur:
        cur.execute(
            """INSERT INTO collector_heartbeats (id, source, last_seen_at, bot_uin, connected, note, disconnected_since)
               VALUES (%s,%s,now(),%s,%s,%s,CASE WHEN %s THEN NULL ELSE now() END)
               ON CONFLICT (id) DO UPDATE
                 SET source = EXCLUDED.source, last_seen_at = now(), bot_uin = EXCLUDED.bot_uin,
                     connected = EXCLUDED.connected, note = EXCLUDED.note,
                     disconnected_since = CASE WHEN EXCLUDED.connected THEN NULL
                                               ELSE COALESCE(collector_heartbeats.disconnected_since, now()) END""",
            (hid, source, bot_uin, connected, note, connected),
        )


def touch_message(conn) -> None:
    """采集端每收到一条消息就更新一次，控制台据此判断链路是否还有流量。"""
    with conn.cursor() as cur:
        cur.execute("UPDATE collector_heartbeats SET last_message_at = now() WHERE id = 1")


def log(conn, level: str, source: str, message: str) -> None:
    with conn.cursor() as cur:
        cur.execute("INSERT INTO system_events (level, source, message) VALUES (%s, %s, %s)",
                    (level, source, message[:2000]))


def event(level: str, source: str, message: str) -> None:
    """记一条事件；失败不影响主流程，但要留下痕迹。"""
    try:
        with connect() as conn:
            log(conn, level, source, message)
    except Exception as e:
        print(f"[event] 记事件失败 {type(e).__name__}: {e}", flush=True)
