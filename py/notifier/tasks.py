"""事项推送：到期提醒、小时合并、每日摘要、过期清理、健康检查。

每 120 秒走一遍 scheduler。通道能力在 njupt.notify，这里只管「什么时候推、推什么」。
"""

from __future__ import annotations

import asyncio
from datetime import datetime
from zoneinfo import ZoneInfo

from njupt import config, db
from njupt.config import CFG
from njupt.notify import alert, notify

TZ = ZoneInfo("Asia/Shanghai")


def _cfg(name: str, default):
    return (CFG.get("notify") or {}).get(name, default)


BOARD = _cfg("board_url", "") or "http://njupt-web-internal:8100"


async def push_qq(text: str, markdown: str = "", button: dict | None = None) -> tuple[bool, str]:
    return await notify("通知平台", text, qq=True, kind="notice",
                        uin=_cfg("push_target_uin", None),
                        markdown=markdown, button=button)


def _button(label: str, url: str) -> dict:
    return {"label": label, "url": url}


def _line(it) -> str:
    due = ""
    if it["due_at"]:
        d = it["due_at"].astimezone(TZ)
        due = f"\n   截止 {d.strftime('%m-%d %H:%M')}"
        left = d - datetime.now(TZ)
        if left.total_seconds() > 0:
            due += f"（还剩 {int(left.total_seconds() // 3600)} 小时）"
        else:
            due += "（已过期）"
    return f"· {it['title']}{due}\n   {it['group_name'] or it['group_id']}\n   {BOARD}/item/{it['id']}"


def _due(it) -> str:
    """列表里的一项：加粗标题，后面跟截止与群名。"""
    head = f"**{it['title']}**"
    meta = []
    if it["due_at"]:
        meta.append(f"截止 {it['due_at'].astimezone(TZ).strftime('%m-%d %H:%M')}")
    meta.append(str(it["group_name"] or it["group_id"]))
    return f"- {head} — {' · '.join(meta)}"


def _md_item(it, left: str) -> str:
    """单条到期提醒的富文本正文。"""
    meta = []
    if it["due_at"]:
        meta.append(f"截止 {it['due_at'].astimezone(TZ).strftime('%m-%d %H:%M')}")
    meta.append(str(it["group_name"] or it["group_id"]))
    return "\n".join([
        f"## ⏰ {left}",
        "",
        f"**{it['title']}**",
        "",
        " · ".join(meta),
        "",
        f"[打开事项]({BOARD}/item/{it['id']})",
    ])


def _mark(conn, item_id, channel, kind, ok, note="", due_at=None):
    # note 记的是这一条走了哪条出口（bot / onebot）与回执，成功也留下，事后能查
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO pushes (item_id, channel, kind, due_at, ok, note) VALUES (%s,%s,%s,%s,%s,%s)",
            (item_id, channel, kind, due_at, ok, note[:500]),
        )


async def hourly(conn) -> None:
    """新事项按小时合并成一条私聊推送。"""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT i.id, i.title, i.topic, i.due_at, i.group_name, i.group_id, i.detail
               FROM items i
               WHERE i.status = 'new' AND i.created_at > now() - interval '7 days'
                 AND NOT EXISTS (SELECT 1 FROM pushes p WHERE p.item_id = i.id AND p.kind = 'new' AND p.ok)
               ORDER BY i.due_at NULLS LAST, i.id LIMIT 20"""
        )
        rows = cur.fetchall()
        if not rows:
            return
        cur.execute("SELECT 1 FROM pushes WHERE kind = 'new' AND sent_at > now() - interval '55 minutes' LIMIT 1")
        if cur.fetchone():
            return
    text = f"📌 通知平台 · {len(rows)} 条新事项\n\n" + "\n\n".join(_line(r) for r in rows)
    markdown = f"## 📌 {len(rows)} 条新事项\n\n" + "\n".join(_due(r) for r in rows) + f"\n\n[打开看板]({BOARD})"
    ok, note = await push_qq(text, markdown, _button("打开看板", BOARD))
    for r in rows:
        _mark(conn, r["id"], "qq", "new", ok, note)
    print(f"[push] 小时合并 {len(rows)} 条 → {'成功' if ok else '失败: ' + note}", flush=True)


def _left_text(hours: float) -> str:
    return f"还有约 {int(hours)} 小时" if hours >= 1 else f"还有约 {int(hours * 60)} 分钟"


async def due_reminders(conn) -> None:
    """按 72/24/2 小时三档提醒；24 与 2 同时发邮件。"""
    offsets = _cfg("due_offsets_hours", [72, 24, 2])
    mail_offsets = _cfg("mail_due_offsets_hours", [24, 2])
    with conn.cursor() as cur:
        cur.execute(
            """SELECT id, title, topic, due_at, group_name, group_id, detail
               FROM items WHERE status = 'new' AND due_at IS NOT NULL
               AND due_at BETWEEN now() AND now() + interval '80 hours' ORDER BY due_at"""
        )
        rows = cur.fetchall()
    now = datetime.now(TZ)
    for it in rows:
        left_h = (it["due_at"].astimezone(TZ) - now).total_seconds() / 3600
        if left_h < 0:
            continue  # 已过截止的交给过期处理
        # 只发「当前最紧」的那一档：消息离截止太近时，松的几档本该早就过去，不能一起补发
        off = min((o for o in offsets if left_h <= o), default=None)
        if off is None:
            continue
        kind = f"due{off}"
        with conn.cursor() as cur:
            # 同一档同一截止只发一次：改期后 due_at 变了，才会重新提醒；
            # 改说明文字、被同一条消息再次并单都不影响。发失败的不算数，30 分钟后重试。
            cur.execute(
                """SELECT 1 FROM pushes WHERE item_id = %s AND kind = %s AND due_at IS NOT DISTINCT FROM %s
                     AND (ok OR sent_at > now() - interval '30 minutes') LIMIT 1""",
                (it["id"], kind, it["due_at"]),
            )
            if cur.fetchone():
                continue
        left = _left_text(left_h)
        ok, note = await push_qq(
            f"⏰ {left}\n\n" + _line(it),
            _md_item(it, left),
            _button("打开事项", f"{BOARD}/item/{it['id']}"),
        )
        _mark(conn, it["id"], "qq", kind, ok, note, it["due_at"])
        if off in mail_offsets:
            mok, mnote = await notify(
                f"[通知平台] {it['title']} {left}",
                _line(it).replace("\n   ", "\n"),
                mail=True, kind="notice",
            )
            _mark(conn, it["id"], "mail", kind, mok, mnote, it["due_at"])
        print(f"[due] #{it['id']} {kind}（{left}）→ {'成功' if ok else '失败: ' + note}", flush=True)


async def digest(conn) -> None:
    """每日摘要：当天新抽出的事项 + 其余动态。"""
    at = _cfg("digest_at", "21:00")
    now = datetime.now(TZ)
    hh, mm = (int(x) for x in at.split(":"))
    today = now.date()
    if (now.hour, now.minute) < (hh, mm):
        return
    with conn.cursor() as cur:
        # 成功过就不再发；失败过的 20 分钟内不重试，避免每轮都打一遍推送通道
        cur.execute(
            """SELECT 1 FROM pushes WHERE kind = 'digest' AND sent_at::date = %s
                 AND (ok OR sent_at > now() - interval '20 minutes') LIMIT 1""",
            (today,),
        )
        if cur.fetchone():
            return
        cur.execute(
            """SELECT id, title, topic, due_at, group_name, group_id, detail
               FROM items WHERE status = 'new' AND created_at::date = %s
               ORDER BY due_at NULLS LAST, id""",
            (today,),
        )
        items = cur.fetchall()
        cur.execute("SELECT day, group_name, note, ts FROM digest_notes WHERE day = %s ORDER BY ts", (today,))
        notes = cur.fetchall()
        cur.execute(
            "SELECT group_id, sum(missing) AS n FROM gaps WHERE detected_at::date = %s GROUP BY group_id ORDER BY 1",
            (today,),
        )
        gap_rows = cur.fetchall()
    if not items and not notes and not gap_rows:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO events (level, source, message) VALUES ('info','digest',%s)",
                (f"{today} 无新事项与动态，不发送摘要",),
            )
        return
    parts = [f"📋 通知平台 · {today.strftime('%m-%d')} 摘要", ""]
    if items:
        parts.append(f"【事项 {len(items)} 条】")
        parts += [_line(i) for i in items]
    if notes:
        parts.append("")
        parts.append("【其余动态】")
        parts += [f"· {n['note']}" for n in notes]
    if gap_rows:
        parts.append("")
        parts.append("【采集缺口】")
        parts += [f"· 群 {g['group_id']} 缺 {g['n']} 条（QQ 离线期间的消息补不回来）" for g in gap_rows]
    parts += ["", f"看板 {BOARD}"]
    md_parts = [f"## 📋 {today.strftime('%m-%d')} 摘要"]
    if items:
        md_parts += ["", f"## 事项 {len(items)} 条", ""] + [_due(i) for i in items]
    if notes:
        md_parts += ["", "## 其余动态", ""] + [f"- {n['note']}" for n in notes]
    if gap_rows:
        md_parts += ["", "## 采集缺口", ""] + [
            f"- 群 {g['group_id']} 缺 {g['n']} 条（QQ 离线期间的消息补不回来）" for g in gap_rows
        ]
    md_parts += ["", f"[打开看板]({BOARD})"]
    ok, note = await push_qq("\n".join(parts), "\n".join(md_parts), _button("打开看板", BOARD))
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO pushes (item_id, channel, kind, ok, note) VALUES (NULL,'qq','digest',%s,%s)",
            (ok, note),
        )
    print(f"[digest] {len(items)} 事项 / {len(notes)} 动态 → {'成功' if ok else '失败: ' + note}", flush=True)


async def expire(conn) -> None:
    with conn.cursor() as cur:
        cur.execute("UPDATE items SET status = 'expired', updated_at = now() WHERE status = 'new' AND due_at < now()")
        if cur.rowcount:
            print(f"[expire] {cur.rowcount} 条已过期", flush=True)
        # 采集端或 worker 没接住的任务，超时判失败；已开始的看 started_at，没开始的看 created_at
        cur.execute(
            """UPDATE task_queue SET state = 'failed', result = '没有被执行（执行方可能不在线）', finished_at = now()
               WHERE state = 'queued' AND created_at < now() - interval '10 minutes'
                  OR state = 'running' AND coalesce(started_at, created_at) < now() - interval '30 minutes'"""
        )
        cur.execute("DELETE FROM task_queue WHERE created_at < now() - interval '30 days'")
        # 事项保留期：按 config 的 retention.items_months 清理已完成/已忽略的旧条目
        months = int((CFG.get("retention") or {}).get("items_months") or 0)
        if months > 0:
            cur.execute(
                """DELETE FROM items
                   WHERE status IN ('done', 'ignored')
                     AND coalesce(updated_at, created_at) < now() - make_interval(months => %s)""",
                (months,),
            )
            if cur.rowcount:
                print(f"[expire] 清理 {cur.rowcount} 条过期事项", flush=True)
        # 事件表只留三个月：采集端断线的同一条告警能刷上百行，不清理会一直涨
        cur.execute("DELETE FROM events WHERE ts < now() - interval '90 days'")
        if cur.rowcount:
            print(f"[expire] 清理 {cur.rowcount} 条过期事件", flush=True)


async def check_collector(conn) -> None:
    """采集端心跳停止或长时间连不上 QQ 时告警。"""
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM heartbeats WHERE id = 1")
        beat = cur.fetchone()
    if not beat:
        return
    now = datetime.now(TZ)
    silent = (now - beat["last_seen_at"].astimezone(TZ)).total_seconds() / 60
    if silent > 10:
        await alert(
            conn, "collector-silent", "[通知平台] 采集端已停止上报",
            f"采集端最后一次心跳是 {beat['last_seen_at'].astimezone(TZ):%Y-%m-%d %H:%M}，距今 {int(silent)} 分钟。\n"
            f"检查笔记本上的采集进程与 {BOARD} 。运行状态在控制台的监测页。",
        )
        return
    if beat["disconnected_since"]:
        down = (now - beat["disconnected_since"].astimezone(TZ)).total_seconds() / 60
        if down > 30:
            await alert(
                conn, "collector-offline", "[通知平台] 采集端未连上 QQ",
                f"采集端已连续 {int(down)} 分钟未连上 QQ 客户端，期间群消息不会被采集。\n"
                f"检查本机的 LLBot 与 QQ 是否在运行。运行状态在控制台的监测页。",
            )


async def check_push(conn) -> None:
    """推送出口连不上时告警：QQ 转发或邮件整条链路挂了不会自己说出来。"""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT count(*) AS n, count(*) FILTER (WHERE NOT ok) AS bad
               FROM pushes WHERE sent_at > now() - interval '1 hour'"""
        )
        row = cur.fetchone()
    if not row or not row["n"] or row["bad"] < 2 or row["bad"] < row["n"]:
        return
    await alert(
        conn, "push-failing", "[通知平台] 通知发不出去",
        f"最近一小时 {row['n']} 次推送全部失败（QQ 或邮件）。\n"
        "检查笔记本到 node-a 的 3001 转发是否还在，以及邮件的 SMTP 配置。",
    )


async def scheduler(conn) -> None:
    """走一遍：心跳、采集端检查、过期处理、到期提醒、小时合并、每日摘要。"""
    await asyncio.to_thread(config.reload_settings)  # 控制台改过的值本轮生效
    db.beat(conn, 2, "通知调度", None, True)
    await check_collector(conn)
    await check_push(conn)
    await expire(conn)
    await due_reminders(conn)
    await hourly(conn)
    await digest(conn)
