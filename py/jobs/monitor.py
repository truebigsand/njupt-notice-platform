"""服务自检：探活任务自己挂了、卡了、被删了，它自己发不出告警，由这里兜。

判据是 probe_status 里最新一轮的时间：探活每 2 分钟一轮，超过 15 分钟没有新数据就说明那条链路断了。
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from datetime import datetime, timezone

from njupt import db
from njupt.notify import notify, quiet_now

STALE_MIN = 15          # 超过这么久没有上报，认为探活端失联
ALERT_EVERY_MIN = 60    # 失联告警最多每小时一条


async def job(conn) -> dict:
    """一轮自检。探活端失联时补一条告警。"""
    db.beat(conn, "monitor")
    with conn.cursor() as cur:
        cur.execute("SELECT max(checked_at) AS at FROM probe_status")
        at = cur.fetchone()["at"]
        cur.execute("SELECT count(*) AS n, count(*) FILTER (WHERE NOT ok) AS bad FROM probe_status")
        counts = cur.fetchone()

    age = int((datetime.now(timezone.utc) - at).total_seconds()) if at else None
    if age is not None and age <= STALE_MIN * 60:
        return {"action": "idle", "ok": True,
                "note": f"{counts['n']} 项，{counts['bad']} 项异常"}

    with conn.cursor() as cur:
        cur.execute(
            """SELECT 1 FROM events
               WHERE source = 'monitor' AND ts > now() - make_interval(mins => %s)
               LIMIT 1""",
            (ALERT_EVERY_MIN,),
        )
        if cur.fetchone():
            return {"action": "idle", "ok": True, "note": "冷却中，本小时已告警"}

    if quiet_now():
        return {"action": "idle", "ok": True,
                "note": f"免打扰时段，探活中断 {(age or 0) // 60} 分钟暂不告警"}
    age_min = (age or 0) // 60
    last = at.astimezone().strftime("%m-%d %H:%M") if at else "从未收到"
    ok, note = await notify(
        "[监测] 探活上报中断",
        f"控制台已有 {age_min} 分钟没收到探活结果，最后一次是 {last}。\n"
        "查集群里的定时作业：kubectl -n njupt get cronjob njupt-jobs，"
        "最近几次执行看 kubectl -n njupt get jobs，"
        "单次日志看 kubectl -n njupt logs job/<job 名>。",
        mail=True, kind="notice",
    )
    db.log(conn, "warn", "monitor",
           f"上报中断 {age_min} 分钟，告警邮件{'成功' if ok else '失败：' + note}")
    return {"action": "alert", "ok": ok, "note": note, "age_min": age_min}


def _main() -> None:
    parser = argparse.ArgumentParser(description="服务自检：探活上报中断时补发告警")
    parser.add_argument("--once", action="store_true", help="跑一轮并打印结果")
    args = parser.parse_args()

    if not args.once:
        print("只支持 --once：由调度表触发，常驻模式已废弃", file=sys.stderr)
        raise SystemExit(2)
    conn = db.connect()
    try:
        out = asyncio.run(job(conn))
    finally:
        conn.close()
    print(json.dumps(out, ensure_ascii=False, default=str))


if __name__ == "__main__":
    _main()
