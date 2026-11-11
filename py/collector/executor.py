"""采集端任务执行器：领 task_queue 里 target=collector 的活并执行。

响应的是页面按钮下发的任务（刷新缓冲、回溯历史、同步群、重新分析、刷新白名单），
触发路径是查队列/等 NOTIFY，与 collector.py 的「WS 推消息进来」是两条独立的路。
"""

from __future__ import annotations

import asyncio
import json
import time

from njupt import db, tasks
from njupt.config import CFG

from . import attach, collector, extract, store


async def job_flush(conn, arg: str) -> str:
    n = len(collector.BUF)
    await collector.flush(conn)
    return f"已处理缓冲里的 {n} 条消息" if n else "缓冲是空的，没有要处理的消息"


async def job_history(conn, arg: str) -> str:
    days = int(arg) if arg.isdigit() else 3
    await collector.analyze_history(conn, days)
    return f"已分析近 {days} 天的历史消息，结果见看板事项"


async def job_group(conn, arg: str) -> str:
    return await collector.sync_groups(conn, arg)


async def job_reanalyze(conn, arg: str) -> str:
    """拿这条事项的原始消息重跑一遍抽取，把新结果写回同一条事项。"""
    item_id = int(arg)
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM items WHERE id = %s", (item_id,))
        it = cur.fetchone()
        cur.execute("SELECT * FROM item_sources WHERE item_id = %s ORDER BY message_time LIMIT 1", (item_id,))
        src = cur.fetchone()
        cur.execute("SELECT name, content FROM item_files WHERE item_id = %s AND content IS NOT NULL", (item_id,))
        blobs = cur.fetchall()
    if not it or not src:
        return "这条事项没有可用的来源消息"
    entry = {
        "group_id": it["group_id"],
        "group_name": it["group_name"],
        "sender_id": it["sender_id"],
        "sender_name": src["sender_name"],
        "time": src["message_time"].astimezone(collector.TZ).strftime("%Y-%m-%d %H:%M:%S") if src["message_time"] else "",
        "text": src["snapshot"],
        "files": [{"name": b["name"], "text": attach.extract_text(b["name"], bytes(b["content"]))} for b in blobs],
        "links": [{"url": u} for u in attach.links(src["snapshot"])],
        "message_id": src["message_id"],
    }
    await collector.fill_content([entry])
    cands = await asyncio.to_thread(store.recent_candidates, conn)
    items, _, _, usage = await extract.extract_items([entry], cands)
    cfg = CFG["extract"]
    with conn.cursor() as cur:  # 重分析单独记一次用量，便于区分成本来源
        cur.execute(
            """INSERT INTO llm_usage (model, kind, prompt_tokens, output_tokens, messages_in, items_found, cost_yuan)
               VALUES (%s,'item',%s,%s,1,0,%s)""",
            (
                cfg["model"], usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0),
                round(usage.get("prompt_tokens", 0) / 1e6 * cfg["price_input_per_m"]
                      + usage.get("completion_tokens", 0) / 1e6 * cfg["price_output_per_m"], 4),
            ),
        )
    hit, score = store.pick_item(items, it)
    if hit is None or score < 0.3:
        return f"重新分析得到 {len(items)} 条，都对不上原来那条（最像的只有 {score:.0%}），未改动"
    new_topic = hit.get("topic") or it["topic"]
    new_due = store.parse_due(hit.get("due_at")) or it["due_at"]
    new_f = store.fingerprint(new_topic, new_due.strftime("%Y-%m-%d") if new_due else "")
    with conn.cursor() as cur:
        # 指纹撞车时保留原值，否则唯一约束会让整个重分析任务失败
        cur.execute(
            """UPDATE items SET title = %s, topic = %s, due_at = %s, submit_method = %s, detail = %s,
                      attachments = %s, confidence = %s,
                      fingerprint = CASE WHEN EXISTS (
                          SELECT 1 FROM items WHERE fingerprint = %s AND id <> %s
                        ) THEN fingerprint ELSE %s END,
                      updated_at = now() WHERE id = %s""",
            (
                hit.get("title") or it["title"], new_topic, new_due,
                hit.get("submit_method") or "", hit.get("detail") or "",
                json.dumps(hit.get("attachments") or [], ensure_ascii=False), hit.get("confidence"),
                new_f, item_id, new_f, item_id,
            ),
        )
    return f"已重新分析：{hit.get('title')}（截止 {new_due or '未定'}）"


async def job_whitelist(conn, arg: str) -> str:
    await asyncio.to_thread(collector.refresh_whitelist, conn)
    return f"白名单已刷新，共 {len(collector.WL)} 个群"


JOBS = {"flush": job_flush, "history": job_history, "group": job_group, "item": job_reanalyze, "whitelist": job_whitelist}


async def _run_job(handler, arg: str) -> str:
    """任务的数据库连接在事件循环里现开现关，避免跨线程借用连接。"""
    conn = db.connect()
    try:
        return await handler(conn, arg)
    finally:
        conn.close()


def _run_one(loop, row: dict) -> None:
    jid = int(row["id"])
    handler = JOBS.get(row["kind"])
    if handler is None:
        tasks.finish(jid, "failed", f"未知任务 {row['kind']}")
        return
    print(f"[ctl] 开始任务 #{jid} {row['kind']} {row['arg']}".rstrip(), flush=True)
    try:
        out = asyncio.run_coroutine_threadsafe(_run_job(handler, row["arg"]), loop).result(timeout=600)
    except TimeoutError:  # 本地等不到结果不代表任务失败，协程还在跑，别落 failed
        print(f"[ctl] 任务 #{jid} 等待超时，协程仍在执行", flush=True)
        return
    except Exception as e:
        out = f"执行失败：{type(e).__name__}: {e}"
        tasks.finish(jid, "failed", out)
        print(f"[ctl] 任务 #{jid} 结束：{out}", flush=True)
        return
    tasks.finish(jid, "done", out)
    print(f"[ctl] 任务 #{jid} 结束：{out}", flush=True)


def watch_jobs(loop) -> None:
    """守着任务通道：NOTIFY 只负责低延迟，正确性靠每轮扫 queued。"""
    while True:
        conn = None
        try:
            conn = db.connect()
            with conn.cursor() as cur:
                cur.execute(f"LISTEN {db.JOB_CHANNEL}")
            print("[ctl] 任务通道已就绪", flush=True)
            while True:
                # 先补积压：采集端离线期间投递的任务不会丢
                while (row := tasks.claim("collector")) is not None:
                    print(f"[ctl] 领到积压任务 #{row['id']} {row['kind']}", flush=True)
                    _run_one(loop, row)
                for note in conn.notifies(timeout=15):
                    if not note.payload.strip().isdigit():
                        continue
                    jid = int(note.payload)
                    conn2 = db.connect()
                    try:
                        with conn2.cursor() as cur:  # 只认还没被领走的，避免重复执行
                            cur.execute(
                                """UPDATE task_queue SET state = 'running', started_at = now()
                                   WHERE id = %s AND state = 'queued' AND target = 'collector'
                                   RETURNING id, kind, arg""",
                                (jid,),
                            )
                            got = cur.fetchone()
                    finally:
                        conn2.close()
                    if got is not None:
                        _run_one(loop, got)
        except Exception as e:
            print(f"[ctl] 任务通道断开，5 秒后重连：{type(e).__name__}: {e}", flush=True)
            time.sleep(5)
        finally:
            # 重连路径不关旧连接的话，进程长跑会一直攒服务端连接
            if conn is not None:
                conn.close()
