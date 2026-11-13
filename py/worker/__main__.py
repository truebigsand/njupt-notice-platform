"""任务 worker：领取 task_queue 里 target=worker 的排队任务并执行。

读报的预览、立即发送、按链接发送都走这里；结果按脚本最后一行 JSON 的约定写回同一行。
单副本串行执行，避免同时抓取与重复发送。
"""

from __future__ import annotations

import asyncio
import json
import threading
import time

from njupt import config, db, tasks
from jobs import reading

POLL_SECONDS = 2
HEARTBEAT_SECONDS = 30
CURRENT = ""  # 正在执行的任务，写进心跳备注；空表示空闲


def _heartbeat_loop() -> None:
    """常驻心跳：任务执行期间也要跳，否则控制台会把长任务判成停滞。"""
    while True:
        try:
            with db.connect() as conn:
                db.beat(conn, 3, "任务 worker", note=CURRENT)
        except Exception as e:
            print(f"[worker] 心跳失败 {type(e).__name__}: {e}", flush=True)
        time.sleep(HEARTBEAT_SECONDS)


async def _run(kind: str, arg: str) -> dict:
    conn = db.connect()
    try:
        if kind == "reading.preview":
            art = await reading.preview(conn)
            summary = await reading.preview_summary(art) if art else None
            return {"ok": bool(art), "article": reading._brief(art),
                    "body": (art or {}).get("body", "")[:2400], "summary": summary}
        if kind == "reading.send":
            ok, note, art = await reading.try_send(conn, kind="manual")
            return {"ok": ok, "note": note, "article": reading._brief(art)}
        if kind == "reading.url":
            ok, note, art = await reading.send_url(conn, arg)
            return {"ok": ok, "note": note, "article": reading._brief(art)}
        return {"ok": False, "note": f"未知任务 {kind}"}
    finally:
        conn.close()


def main() -> None:
    global CURRENT
    print("[worker] 就绪", flush=True)
    threading.Thread(target=_heartbeat_loop, daemon=True).start()
    while True:
        try:
            row = tasks.claim("worker")
        except Exception as e:
            print(f"[worker] 领取失败 {type(e).__name__}: {e}", flush=True)
            time.sleep(POLL_SECONDS)
            continue
        if not row:
            time.sleep(POLL_SECONDS)
            continue
        jid, kind, arg = int(row["id"]), row["kind"], row["arg"] or ""
        CURRENT = f"#{jid} {kind}"
        print(f"[worker] 开始 #{jid} {kind} {arg}".rstrip(), flush=True)
        try:
            config.reload_settings()   # 控制台改过读报板块等设置，执行前重读一次
            result = asyncio.run(_run(kind, arg))
            state = "done" if result.get("ok") else "failed"
            tasks.finish(jid, state, result)
        except Exception as e:
            detail = f"{type(e).__name__}: {e}"
            try:
                tasks.finish(jid, "failed", {"ok": False, "note": detail})
            except Exception as e2:
                print(f"[worker] 写回失败 #{jid}：{type(e2).__name__}: {e2}", flush=True)
            result = {"ok": False, "note": detail}
        CURRENT = ""
        print(f"[worker] 结束 #{jid} {result}", flush=True)


if __name__ == "__main__":
    main()
