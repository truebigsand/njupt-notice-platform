"""事项推送：到期提醒、小时合并、每日摘要、过期清理。

什么时候轮到这些函数由 njupt.schedule 决定；函数体里保留的是**业务窗口**
（21:00 之后才发摘要、55 分钟内不重复合并、同一档到期提醒只发一次），
两者不是一回事：一个是调度，一个是「这一轮该不该发」。
"""

from __future__ import annotations

from datetime import datetime

from njupt import db
from njupt.config import CFG
from njupt.notify import notify

from .reading_render import TZ


def _cfg(name: str, default):
    return (CFG.get("notify") or {}).get(name, default)


BOARD = _cfg("board_url", "") or "http://njupt-web-internal:8100"


async def push_qq(notice: dict) -> tuple[bool, str]:
    """把结构化内容交给通道：渲染（纯文本 / Markdown / HTML）由各通道自己决定。"""
    return await notify("通知平台", "", qq=True, kind="notice",
                        uin=_cfg("push_target_uin", None), notice=notice)


def _item(it) -> dict:
    return {
        "id": it["id"],
        "title": it["title"],
        "due": it["due_at"].isoformat() if it["due_at"] else None,
        "group": it["group_name"] or str(it["group_id"]),
    }


def _mark(conn, item_id, channel, kind, ok, note="", due_at=None):
    # note 记的是这一条走了哪条出口（bot / onebot）与回执，成功也留下，事后能查
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO pushes (item_id, channel, kind, due_at, ok, note) VALUES (%s,%s,%s,%s,%s,%s)",
            (item_id, channel, kind, due_at, ok, note[:500]),
        )


def _left_text(hours: float) -> str:
    return f"还有约 {int(hours)} 小时" if hours >= 1 else f"还有约 {int(hours * 60)} 分钟"


async def hourly(conn) -> dict:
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
            return {"action": "idle", "ok": True, "note": "没有待发的新事项"}
        cur.execute("SELECT 1 FROM pushes WHERE kind = 'new' AND sent_at > now() - interval '55 minutes' LIMIT 1")
        if cur.fetchone():
            return {"action": "idle", "ok": True, "note": "55 分钟内已合并过"}
    notice = {"kind": "new", "items": [_item(r) for r in rows], "url": BOARD}
    ok, note = await push_qq(notice)
    for r in rows:
        _mark(conn, r["id"], "qq", "new", ok, note)
    print(f"[push] 小时合并 {len(rows)} 条 → {'成功' if ok else '失败: ' + note}", flush=True)
    return {"action": "send", "ok": ok, "note": note, "count": len(rows)}


async def due(conn) -> dict:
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
    sent = 0
    failed = 0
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
        notice = {"kind": "due", "title": left, "items": [_item(it)], "url": f"{BOARD}/item/{it['id']}"}
        ok, note = await push_qq(notice)
        _mark(conn, it["id"], "qq", kind, ok, note, it["due_at"])
        sent += 1
        failed += 0 if ok else 1
        if off in mail_offsets:
            mok, mnote = await notify(
                f"[通知平台] {it['title']} {left}", "", mail=True, kind="notice", notice=notice,
            )
            _mark(conn, it["id"], "mail", kind, mok, mnote, it["due_at"])
            failed += 0 if mok else 1
        print(f"[due] #{it['id']} {kind}（{left}）→ {'成功' if ok else '失败: ' + note}", flush=True)
    return {"action": "send" if sent else "idle", "ok": failed == 0, "count": sent}


async def digest(conn) -> dict:
    """每日摘要：当天新抽出的事项 + 其余动态。到点之前什么都不做。"""
    at = _cfg("digest_at", "21:00")
    now = datetime.now(TZ)
    hh, mm = (int(x) for x in at.split(":"))
    today = now.date()
    if (now.hour, now.minute) < (hh, mm):
        return {"action": "idle", "ok": True, "note": f"未到 {at}"}
    with conn.cursor() as cur:
        # 成功过就不再发；失败过的 20 分钟内不重试，避免每轮都打一遍推送通道
        cur.execute(
            """SELECT 1 FROM pushes WHERE kind = 'digest' AND sent_at::date = %s
                 AND (ok OR sent_at > now() - interval '20 minutes') LIMIT 1""",
            (today,),
        )
        if cur.fetchone():
            return {"action": "idle", "ok": True, "note": "今天已发或刚失败过"}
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
        db.log(conn, "info", "digest", f"{today} 无新事项与动态，不发送摘要")
        return {"action": "idle", "ok": True, "note": "今天没有内容"}
    notice = {
        "kind": "digest",
        "title": today.strftime("%m-%d"),
        "items": [_item(i) for i in items],
        "notes": [n["note"] for n in notes],
        "gaps": [f"群 {g['group_id']} 缺 {g['n']} 条（QQ 离线期间的消息补不回来）" for g in gap_rows],
        "url": BOARD,
    }
    ok, note = await push_qq(notice)
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO pushes (item_id, channel, kind, ok, note) VALUES (NULL,'qq','digest',%s,%s)",
            (ok, note),
        )
    print(f"[digest] {len(items)} 事项 / {len(notes)} 动态 → {'成功' if ok else '失败: ' + note}", flush=True)
    return {"action": "send", "ok": ok, "note": note, "count": len(items)}


async def expire(conn) -> dict:
    """过期标记 + 任务超时回收 + 保留期清理。停用群的事项不动：可见性由视图给定。"""
    changed = 0
    with conn.cursor() as cur:
        cur.execute(
            """UPDATE items SET status = 'expired', updated_at = now()
               WHERE status = 'new' AND due_at < now()
                 AND id IN (SELECT id FROM items_visible)"""
        )
        if cur.rowcount:
            changed = cur.rowcount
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
    return {"action": "expire", "ok": True, "count": changed}
