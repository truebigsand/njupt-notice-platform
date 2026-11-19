"""调度：什么时候跑由 schedules 表回答，作业本身只负责做事。

一轮 `python3 -m jobs` 查表决定这一分钟跑谁；每个作业用 advisory lock 防重入，
单作业超时由表里的 deadline_sec 控制。加一个定时作业 = 插一行 + 写一个函数，
不再需要改清单、改循环、记一个新的心跳 id。
"""

from __future__ import annotations

import asyncio
import time
from datetime import datetime
from zoneinfo import ZoneInfo

from . import db

TZ = ZoneInfo("Asia/Shanghai")

# 支持的 cron 子集：*、*/N、N，以及逗号分隔的列表。
# 部署里只用到这几种节奏，写一个完整实现反而是多余的维护面。
_BOUNDS = ((0, 59), (0, 23), (1, 31), (1, 12), (0, 6))


def _field(expr: str, value: int, low: int) -> bool:
    for part in expr.split(","):
        part = part.strip()
        if part == "*":
            return True
        if part.startswith("*/"):
            try:
                step = int(part[2:])
            except ValueError:
                continue
            if step > 0 and (value - low) % step == 0:
                return True
        elif part.isdigit() and int(part) == value:
            return True
    return False


def matches(cron: str, now: datetime) -> bool:
    parts = cron.split()
    if len(parts) != 5:
        return False
    # cron 的星期 0/7 = 周日；isoweekday 是 1..7（周一..周日）
    values = (now.minute, now.hour, now.day, now.month, now.isoweekday() % 7)
    return all(_field(p, v, bounds[0]) for p, v, bounds in zip(parts, values, _BOUNDS))


def due(conn, now: datetime | None = None) -> list[dict]:
    """这一分钟该跑的作业。只看 enabled，不做去重——重入由 run() 的锁挡。"""
    now = now or datetime.now(TZ)
    with conn.cursor() as cur:
        cur.execute("SELECT name, cron, deadline_sec FROM schedules WHERE enabled ORDER BY name")
        rows = cur.fetchall()
    return [row for row in rows if matches(row["cron"], now)]


def _verdict(out) -> tuple[bool, str]:
    if isinstance(out, dict):
        ok = out.get("ok")
        return (True if ok is None else bool(ok)), str(out.get("note") or out.get("action") or "")
    return True, ""


async def run(name: str, fn, deadline_sec: int = 240) -> dict:
    """加锁、限时、写回。拿不到锁说明上一轮还没跑完，直接跳过。"""
    conn = db.connect()
    started = time.monotonic()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT pg_try_advisory_lock(hashtext(%s)) AS ok", (f"schedule:{name}",))
            if not cur.fetchone()["ok"]:
                return {"name": name, "ok": True, "note": "上一轮未结束，跳过"}
            cur.execute("UPDATE schedules SET last_started_at = now() WHERE name = %s", (name,))
        try:
            out = await asyncio.wait_for(fn(conn), timeout=deadline_sec)
            ok, note = _verdict(out)
        except asyncio.TimeoutError:
            ok, note = False, f"超过 {deadline_sec}s 未结束"
        except Exception as e:  # 作业自己的异常不外抛，否则一轮里其他作业被拖掉
            ok, note = False, f"{type(e).__name__}: {e}"
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE schedules SET last_finished_at = now(), last_ok = %s WHERE name = %s",
                    (ok, name),
                )
                cur.execute("SELECT pg_advisory_unlock(hashtext(%s))", (f"schedule:{name}",))
        except Exception as e:
            # 作业被超时打断时这条连接可能已经不可用；结果照常返回，
            # 锁由下面的 close() 释放（advisory lock 是会话级的）
            note = f"{note}（记账失败 {type(e).__name__}）"
        return {"name": name, "ok": ok, "note": note[:200],
                "seconds": round(time.monotonic() - started, 1)}
    finally:
        conn.close()
