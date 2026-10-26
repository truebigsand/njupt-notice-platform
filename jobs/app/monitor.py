"""监测数据：只读展示，数据由 core 上的 watchdog 每轮推过来。"""

from __future__ import annotations

import asyncio
import os
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

from . import channels, db

STALE_MIN = 15          # 超过这么久没有上报，认为探活端失联
ALERT_EVERY_MIN = 60    # 失联告警最多每小时一条


def ingest(payload: dict) -> dict:
    """收一轮上报：逐项 upsert，配置里已删掉的目标随之清除。"""
    names: list[str] = []
    with db.connect() as conn, conn.cursor() as cur:
        for t in payload.get("targets") or []:
            name = str(t.get("name") or "").strip()
            if not name:
                continue
            names.append(name)
            cur.execute(
                """INSERT INTO monitor_status (name, ok, note, since, checked_at)
                   VALUES (%s, %s, %s, to_timestamp(%s), now())
                   ON CONFLICT (name) DO UPDATE
                      SET ok = EXCLUDED.ok, note = EXCLUDED.note,
                          since = EXCLUDED.since, checked_at = now()""",
                (name, bool(t.get("ok")), str(t.get("note") or "")[:200], t.get("since")),
            )
        if names:
            cur.execute("DELETE FROM monitor_status WHERE name <> ALL(%s)", (names,))
        cur.execute("SELECT count(*) AS n FROM monitor_status")
        total = cur.fetchone()["n"]
    return {"count": len(names), "total": total}


def snapshot() -> dict:
    with db.connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT * FROM monitor_status ORDER BY ok, name")
        rows = cur.fetchall()
        cur.execute("SELECT max(checked_at) AS at FROM monitor_status")
        at = cur.fetchone()["at"]
    age = int((datetime.now(timezone.utc) - at).total_seconds()) if at else None
    return {"rows": rows, "bad": [r for r in rows if not r["ok"]], "at": at,
            "age": age, "stale": age is None or age > STALE_MIN * 60}


def notice_status() -> dict | None:
    """通知平台（njupt_notice 库）的运行状态：心跳、采集缺口、最近告警。

    用只读角色取数；没配置或连不上时返回带 error 的结果，页面照常显示其它部分。
    """
    if not os.environ.get("NOTICE_PGHOST"):
        return None
    try:
        conn = psycopg.connect(
            host=os.environ["NOTICE_PGHOST"],
            port=int(os.environ.get("NOTICE_PGPORT", "5432")),
            dbname=os.environ.get("NOTICE_PGDATABASE", "njupt_notice"),
            user=os.environ.get("NOTICE_PGUSER", ""),
            password=os.environ.get("NOTICE_PGPASSWORD", ""),
            autocommit=True, connect_timeout=8,
            options="-c timezone=Asia/Shanghai", row_factory=dict_row,
        )
    except Exception as e:
        return {"error": f"{type(e).__name__}: {e}"}
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id, source, last_seen_at, disconnected_since, connected "
                        "FROM heartbeat ORDER BY id")
            beats = cur.fetchall()
            cur.execute("""SELECT count(*) AS n, coalesce(sum(missing), 0) AS missing FROM gaps
                           WHERE detected_at > now() - interval '24 hours'""")
            gaps = cur.fetchone()
            cur.execute("""SELECT group_id, missing, detected_at, note FROM gaps
                           ORDER BY detected_at DESC LIMIT 5""")
            gap_rows = cur.fetchall()
            cur.execute("SELECT ts, level, message FROM events WHERE level IN ('warn', 'error') "
                        "ORDER BY ts DESC LIMIT 3")
            alerts = cur.fetchall()
            cur.execute("SELECT count(*) AS n FROM items WHERE status = 'new'")
            new_items = cur.fetchone()["n"]
    except Exception as e:
        return {"error": f"{type(e).__name__}: {e}"}
    finally:
        conn.close()

    now = datetime.now(timezone.utc)
    for b in beats:
        age = int((now - b["last_seen_at"]).total_seconds()) if b["last_seen_at"] else None
        b["age"] = age
        if b["id"] == 1:                       # 采集端：还要看 QQ 连接
            if age is None or age > 600:
                b["state"], b["ok"] = "心跳停止", False
                b["detail"] = "没有心跳记录" if age is None else f"最近心跳距今 {age // 60} 分钟"
            elif b["disconnected_since"]:
                down = int((now - b["disconnected_since"]).total_seconds() // 60)
                b["state"], b["ok"] = "QQ 未连接", False
                b["detail"] = f"已断开 {down} 分钟，期间群消息不会采集"
            else:
                b["state"], b["ok"] = "正常", True
                b["detail"] = "已连上 QQ"
        else:
            b["ok"] = (age or 0) <= 360
            b["state"] = "正常" if b["ok"] else "停滞"
            b["detail"] = "无心跳记录" if age is None else f"距今 {age // 60} 分钟"
    return {"beats": beats, "gaps": gaps, "gap_rows": gap_rows,
            "alerts": alerts, "new_items": new_items}


def backup_status() -> dict:
    """备份目录里最新一份有多新。只读本机文件，本身不做备份。"""
    base = Path(os.environ.get("BACKUP_DIR", "/opt/njupt/backup"))
    if not base.is_dir():
        return {"error": f"目录不存在：{base}"}
    now = datetime.now(timezone.utc)

    def newest(pattern: str) -> dict | None:
        files = [p for p in base.glob(pattern) if p.is_file() and not p.name.endswith(".sha256")]
        if not files:
            return None
        p = max(files, key=lambda x: x.stat().st_mtime)
        at = datetime.fromtimestamp(p.stat().st_mtime, timezone.utc)
        return {"name": p.name, "at": at, "age_days": int((now - at).total_seconds() // 86400)}

    return {"config": newest("config-*.tar.gz"), "dump": newest("pg-njupt*.dump"), "dir": str(base)}


def _alerted_recently() -> bool:
    with db.connect() as conn, conn.cursor() as cur:
        cur.execute("""SELECT 1 FROM events
                       WHERE source = 'monitor' AND ts > now() - make_interval(mins => %s)
                       LIMIT 1""", (ALERT_EVERY_MIN,))
        return cur.fetchone() is not None


def guard_once() -> dict:
    """探活端自己失联时补一条告警——它自己发不出来，只能由这里兜。返回本轮结果。"""
    try:
        snap = snapshot()
        if not snap["stale"] or _alerted_recently():
            return {"action": "idle", "stale": snap["stale"]}
        age_min = (snap["age"] or 0) // 60
        last = snap["at"].astimezone().strftime("%m-%d %H:%M") if snap["at"] else "从未收到"
        res = asyncio.run(channels.notify(
            "[监测] 探活上报中断",
            f"控制台已有 {age_min} 分钟没收到探活上报，最后一次是 {last}。\n"
            "在 core 上查：systemctl status njupt-watchdog.timer、"
            "journalctl -u njupt-watchdog.service -n 50",
            mail=True, kind="notice",
        ))
        ok, note = res.get("mail", (False, "未发送"))
        db.event("warn", "monitor",
                 f"上报中断 {age_min} 分钟，告警邮件{'成功' if ok else '失败：' + note}")
        return {"action": "alert", "ok": ok, "note": note, "age_min": age_min}
    except Exception as e:
        db.event("error", "monitor", f"自检异常 {type(e).__name__}: {e}")
        return {"action": "error", "note": f"{type(e).__name__}: {e}"}


async def guard() -> None:
    while True:
        await asyncio.sleep(STALE_MIN * 60 // 3)
        await asyncio.to_thread(guard_once)


def _main() -> None:
    import argparse
    import json

    parser = argparse.ArgumentParser(description="监测：探活上报中断时补发告警（timer 用 --once）")
    parser.add_argument("--once", action="store_true", help="只跑一轮并打印结果")
    args = parser.parse_args()

    if not args.once:
        asyncio.run(guard())
        return
    print(json.dumps(guard_once(), ensure_ascii=False, default=str))


if __name__ == "__main__":
    _main()
