"""数据库访问：通知库的连接与心跳。"""

import os

import psycopg
from psycopg.rows import dict_row

from . import config  # noqa: F401  导入即把 .env 载入环境变量


def connect() -> psycopg.Connection:
    return psycopg.connect(
        host=os.environ["PGHOST"],
        port=int(os.environ["PGPORT"]),
        dbname=os.environ["PGDATABASE"],
        user=os.environ["PGUSER"],
        password=os.environ["PGPASSWORD"],
        autocommit=True,
        connect_timeout=15,
        target_session_attrs=os.environ.get("PGTARGETSESSIONATTRS", "read-write"),
        options="-c timezone=Asia/Shanghai",
        row_factory=dict_row,
    )


def beat(conn, hid: int, source: str, bot_uin=None, connected: bool = False, note: str = "") -> None:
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
