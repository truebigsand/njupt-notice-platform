"""链路自检：采集端掉线、推送出口连续失败时告警。

这两个不是推送任务，是「推送链路本身还通不通」的判断，所以和 notify 分开。
"""

from __future__ import annotations

from datetime import datetime

from njupt.notify import alert

from .notify import BOARD, TZ


async def collector(conn) -> dict:
    """采集端心跳停止或长时间连不上 QQ 时告警。"""
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM heartbeats WHERE component = 'collector'")
        beat = cur.fetchone()
    if not beat:
        return {"action": "idle", "ok": True, "note": "没有采集端心跳行"}
    now = datetime.now(TZ)
    silent = (now - beat["last_seen_at"].astimezone(TZ)).total_seconds() / 60
    if silent > 10:
        # 以最后一次心跳为这次故障的起点：同一场静默只发一封
        await alert(
            conn, "collector-silent", "[通知平台] 采集端已停止上报",
            f"采集端最后一次心跳是 {beat['last_seen_at'].astimezone(TZ):%Y-%m-%d %H:%M}，距今 {int(silent)} 分钟。\n"
            f"检查笔记本上的采集进程与 {BOARD} 。运行状态在控制台的监测页。",
            since=beat["last_seen_at"],
        )
        return {"action": "alert", "ok": True, "note": f"静默 {int(silent)} 分钟"}
    if beat["disconnected_since"]:
        down = (now - beat["disconnected_since"].astimezone(TZ)).total_seconds() / 60
        if down > 30:
            # 同一次断线只发一封：起点是 disconnected_since
            await alert(
                conn, "collector-offline", "[通知平台] 采集端未连上 QQ",
                f"采集端已连续 {int(down)} 分钟未连上 QQ 客户端，期间群消息不会被采集。\n"
                f"检查本机的 LLBot 与 QQ 是否在运行。运行状态在控制台的监测页。",
                since=beat["disconnected_since"],
            )
            return {"action": "alert", "ok": True, "note": f"断线 {int(down)} 分钟"}
    return {"action": "idle", "ok": True, "note": ""}


async def push(conn) -> dict:
    """推送出口连不上时告警：QQ 转发或邮件整条链路挂了不会自己说出来。"""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT count(*) AS n, count(*) FILTER (WHERE NOT ok) AS bad,
                      (SELECT max(sent_at) FROM deliveries WHERE ok) AS last_ok
               FROM deliveries WHERE sent_at > now() - interval '1 hour'"""
        )
        row = cur.fetchone()
    if not row or not row["n"] or row["bad"] < 2 or row["bad"] < row["n"]:
        return {"action": "idle", "ok": True, "note": ""}
    # 起点是最近一次成功投递：这之后已经报过的故障不再重复发
    await alert(
        conn, "push-failing", "[通知平台] 通知发不出去",
        f"最近一小时 {row['n']} 次推送全部失败（QQ 或邮件）。\n"
        "检查笔记本到 node-a 的 3001 转发是否还在，以及邮件的 SMTP 配置。",
        since=row["last_ok"],
    )
    return {"action": "alert", "ok": True, "note": f"{row['n']} 次全失败"}
