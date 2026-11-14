"""数据库访问：连接、心跳、事件。业务查询留在各自模块里。"""

from __future__ import annotations

import os

import psycopg
from psycopg.rows import dict_row

from .config import DB_DSN

JOB_CHANNEL = "njupt_job"

# 组件名是稳定标识：进程按名字上报心跳，判活读 heartbeats 里该行自报的阈值。
# 命名规则：包名 = 部署单元 = 组件名（collector 无 k8s 资源，worker / jobs 各对应一个）。
# 这里只放显示名，新增组件要同时在 heartbeats 里有一行（见 migration）。
COMPONENTS = {
    "collector": "采集端",
    "jobs": "定时作业",
    "worker": "任务 worker",
    "reading": "读报",
    "monitor": "自检",
}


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
        # 语句超时 + keepalive：链路断在半路时，没有这两样会一直挂在重传上，
        # 表现为进程还在、心跳却不动，消息只能堆在内存里。
        options="-c timezone=Asia/Shanghai -c statement_timeout=30000",
        keepalives=1,
        keepalives_idle=30,
        keepalives_interval=10,
        keepalives_count=3,
        row_factory=dict_row,
    )


def beat(conn, component: str, *, bot_uin=None, connected: bool = True, note: str = "") -> None:
    """心跳：一个组件一行，按名字上报，id 只是在表里排顺序。

    component 必须在 COMPONENTS 里登记：名字写错、或者调用方还按老签名的位置传参，
    在这里就直接报错，不要拖到数据库报一个 bigint 类型错。
    connected=False 时记下从什么时候开始断的，恢复后清空——断线时长要靠它算。
    """
    if component not in COMPONENTS:
        raise ValueError(
            f"未知组件 {component!r}：先加到 njupt.db.COMPONENTS，"
            f"并在 heartbeats 里有一行（见 prisma migration）"
        )
    with conn.cursor() as cur:
        cur.execute(
            """INSERT INTO heartbeats
                  (id, component, source, last_seen_at, bot_uin, connected, note, disconnected_since)
               VALUES (COALESCE((SELECT max(id) + 1 FROM heartbeats), 1), %s, %s, now(), %s, %s, %s,
                       CASE WHEN %s THEN NULL ELSE now() END)
               ON CONFLICT (component) DO UPDATE
                 SET last_seen_at = now(), bot_uin = EXCLUDED.bot_uin,
                     connected = EXCLUDED.connected, note = EXCLUDED.note,
                     disconnected_since = CASE WHEN EXCLUDED.connected THEN NULL
                                               ELSE COALESCE(heartbeats.disconnected_since, now()) END""",
            (component, COMPONENTS.get(component, component), bot_uin, connected, note, connected),
        )


def touch_message(conn) -> None:
    """采集端每收到一条消息就更新一次，控制台据此判断链路是否还有流量。"""
    with conn.cursor() as cur:
        cur.execute("UPDATE heartbeats SET last_message_at = now() WHERE component = 'collector'")


def log(conn, level: str, source: str, message: str) -> None:
    with conn.cursor() as cur:
        cur.execute("INSERT INTO events (level, source, message) VALUES (%s, %s, %s)",
                    (level, source, message[:2000]))


def event(level: str, source: str, message: str) -> None:
    """记一条事件；失败不影响主流程，但要留下痕迹。"""
    try:
        with connect() as conn:
            log(conn, level, source, message)
    except Exception as e:
        print(f"[event] 记事件失败 {type(e).__name__}: {e}", flush=True)
