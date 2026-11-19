"""定时作业入口：一轮把所有到点的作业并发跑掉，也可以指定一个作业手动跑。

和 `python3 -m worker` 并列：worker 等队列（页面点击下发），这里等时间（schedules 表到点）。
作业之间互不调用，一个作业抛异常不影响同轮其他作业。
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys

from njupt import db, schedule

from . import health, monitor, notify, reading, watchdog

JOBS = {
    "reading": reading.job,
    "notify.due": notify.due,
    "notify.hourly": notify.hourly,
    "notify.digest": notify.digest,
    "notify.expire": notify.expire,
    "notify.collector": health.collector,
    "notify.push": health.push,
    "monitor": monitor.job,
    "watchdog": watchdog.job,
}


async def run_once() -> list[dict]:
    """跑一轮：查表 → 并发执行 → 各自写回。没有到点的作业就什么都不做。"""
    conn = db.connect()
    try:
        db.beat(conn, "jobs")
        plan = [row for row in schedule.due(conn) if row["name"] in JOBS]
    finally:
        conn.close()
    if not plan:
        return []
    # 一个作业炸掉不能吞掉同轮其他作业的结果
    results = await asyncio.gather(
        *(schedule.run(row["name"], JOBS[row["name"]], row["deadline_sec"]) for row in plan),
        return_exceptions=True,
    )
    return [
        item if isinstance(item, dict)
        else {"ok": False, "note": f"{type(item).__name__}: {item}"}
        for item in results
    ]


async def run_one(name: str) -> dict:
    """手动触发一个作业，不看 cron。页面与命令行都用它。"""
    if name not in JOBS:
        raise SystemExit(f"未知作业 {name}，可选：{', '.join(sorted(JOBS))}")
    conn = db.connect()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT deadline_sec FROM schedules WHERE name = %s", (name,))
            row = cur.fetchone()
    finally:
        conn.close()
    return await schedule.run(name, JOBS[name], (row or {}).get("deadline_sec", 240))


def _list() -> None:
    conn = db.connect()
    try:
        with conn.cursor() as cur:
            cur.execute("""SELECT name, cron, enabled, last_ok, last_finished_at
                           FROM schedules ORDER BY name""")
            for row in cur.fetchall():
                mark = "ok" if row["last_ok"] else ("—" if row["last_ok"] is None else "失败")
                print(f"{row['name']:<18} {row['cron']:<14} {'启用' if row['enabled'] else '停用'} "
                      f"{mark:<4} {row['last_finished_at'] or ''}")
    finally:
        conn.close()


def _main() -> None:
    parser = argparse.ArgumentParser(description="定时任务：跑一轮到点的作业，或指定一个作业")
    parser.add_argument("--once", action="store_true", help="跑一轮到点的作业（CronJob 用）")
    parser.add_argument("--job", help="只跑指定作业，忽略 cron")
    parser.add_argument("--list", action="store_true", help="打印调度表与上次结果")
    args = parser.parse_args()

    if args.list:
        _list()
        return
    if args.job:
        print(json.dumps(asyncio.run(run_one(args.job)), ensure_ascii=False, default=str))
        return
    if not args.once:
        print("只支持 --once / --job / --list", file=sys.stderr)
        raise SystemExit(2)
    print(json.dumps(asyncio.run(run_once()), ensure_ascii=False, default=str))


if __name__ == "__main__":
    _main()
