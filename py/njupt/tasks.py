"""任务队列：提交、领取、写回。

页面下发的任务落 task_queue，采集端和 worker 各自领自己 target 的行。
写端和读端原来分散在三个模块，状态机改一处要翻三个文件，收到这里。
"""

from __future__ import annotations

import json
import time

from . import db
from .db import JOB_CHANNEL


def submit(kind: str, arg: str = "", target: str = "collector") -> int:
    """把任务排进队列后立刻返回，不等执行结果。"""
    conn = db.connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO task_queue (kind, arg, target) VALUES (%s, %s, %s) RETURNING id",
                (kind, arg, target),
            )
            jid = cur.fetchone()["id"]
            cur.execute("SELECT pg_notify(%s, %s)", (JOB_CHANNEL, str(jid)))  # NOTIFY 不吃绑定参数
        return jid
    finally:
        conn.close()


def job(jid: int) -> dict | None:
    conn = db.connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, kind, arg, state, result, created_at, finished_at FROM task_queue WHERE id = %s",
                (jid,),
            )
            return cur.fetchone()
    finally:
        conn.close()


def claim(target: str) -> dict | None:
    """原子领一条 queued 的活；没有就返回 None。

    用独立短连接：监听连接要一直挂着等 NOTIFY，不能被任务读写搅乱状态。
    """
    conn = db.connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """UPDATE task_queue SET state = 'running', started_at = now()
                   WHERE id = (
                     SELECT id FROM task_queue WHERE state = 'queued' AND target = %s
                     ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
                   )
                   RETURNING id, kind, arg""",
                (target,),
            )
            return cur.fetchone()
    finally:
        conn.close()


def finish(jid: int, state: str, result) -> None:
    """写回结果。字符串原样存，字典序列化成 JSON。"""
    text = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False)
    conn = db.connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """UPDATE task_queue SET state = %s, result = %s, finished_at = now()
                   WHERE id = %s AND state = 'running'""",
                (state, text, jid),
            )
    finally:
        conn.close()


def wait(jid: int, timeout: float = 120.0) -> dict | None:
    """等任务结束，供命令行使用；超时返回当时的行。"""
    deadline = time.monotonic() + timeout
    while True:
        row = job(jid)
        if row is None or row["state"] != "running" or time.monotonic() > deadline:
            return row
        time.sleep(0.5)
