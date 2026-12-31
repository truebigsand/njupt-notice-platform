"""探活：每 2 分钟探一遍固定目标，结果写 probe_status，故障与恢复发一封告警。

只判断「进程还在、端口能连、页面能开」，不做业务健康检查。
范围是本地与集群内能看到的东西；跨网络的目标如果链路本身不稳，探活会如实报故障。
"""

from __future__ import annotations

import argparse
import asyncio
import socket
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime

import psycopg

from njupt import db
from njupt.config import CFG, DB_DSN
from njupt.notify import notify_sync

DOWN_GRACE_MIN = 8        # 故障持续超过该分钟数才报：跨中继的链路常有几分钟抖动，不报


def load_targets() -> list[dict]:
    """从配置目录 config.toml 的 [[watchdog.targets]] 读取探活目标。

    每项支持 kind = "http" | "tcp" | "pg"，示例：
      [[watchdog.targets]]
      name = "看板"
      kind = "http"
      url = "https://notice.example.com/"
      expect = 200
    """
    raw = (CFG.get("watchdog") or {}).get("targets")
    return list(raw) if isinstance(raw, list) else []


def detail(e: Exception) -> str:
    """把异常压成一行能看懂的原因：URLError 的根因在 reason 里，只记类名等于没记。"""
    reason = getattr(e, "reason", "")
    text = f"{type(e).__name__}: {reason}" if reason else f"{type(e).__name__}: {e}"
    return text[:80]


def probe_once(t: dict, timeout: float = 6.0) -> tuple[bool, str]:
    kind = t.get("kind", "http")
    if kind == "http":
        req = urllib.request.Request(t["url"], headers={"User-Agent": "njupt-watchdog"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status == int(t.get("expect", 200)), f"HTTP {r.status}"
        except urllib.error.HTTPError as e:
            return e.code == int(t.get("expect", 200)), f"HTTP {e.code}"
        except Exception as e:
            return False, detail(e)
    if kind == "tcp":
        try:
            with socket.create_connection((t["host"], int(t["port"])), timeout=timeout):
                return True, "tcp ok"
        except Exception as e:
            return False, detail(e)
    if kind == "pg":
        try:
            with psycopg.connect(
                host=t["host"], port=int(t.get("port", 5432)), dbname=t.get("db", "njupt"),
                user=t.get("user", "njupt_app"), password=DB_DSN["password"],
                connect_timeout=int(timeout), autocommit=True,
            ) as conn, conn.cursor() as cur:
                cur.execute(t["sql"])
                row = cur.fetchone()
            out = "" if row is None else str(row[0])
            return out == str(t.get("expect", "1")), f"pg: {out or '空'}"
        except Exception as e:
            return False, detail(e)
    return False, "未知的探测类型"


def probe(t: dict, timeout: float = 6.0, retries: int = 1) -> tuple[bool, str]:
    """探一次，失败后隔 2 秒再试一遍：跨中继的链路偶尔丢几秒，不该记成一次故障。"""
    for attempt in range(retries + 1):
        ok, note = probe_once(t, timeout)
        if ok or attempt == retries:
            return ok, note
        time.sleep(2)
    return False, "探活未执行"


def load_state(conn) -> dict[str, dict]:
    with conn.cursor() as cur:
        cur.execute("SELECT name, ok, since, alerted_at FROM probe_status")
        return {r["name"]: r for r in cur.fetchall()}


def save_state(conn, name: str, ok: bool, note: str, since, alerted_at) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """INSERT INTO probe_status (name, ok, note, since, checked_at, alerted_at)
               VALUES (%s, %s, %s, %s, now(), %s)
               ON CONFLICT (name) DO UPDATE
                 SET ok = EXCLUDED.ok, note = EXCLUDED.note, since = EXCLUDED.since,
                     checked_at = now(), alerted_at = EXCLUDED.alerted_at""",
            (name, ok, note[:200], since, alerted_at),
        )


def run_once() -> int:
    targets = load_targets()
    if not targets:
        print("未配置 watchdog.targets，跳过本轮探活")
        return 0
    conn = db.connect()
    try:
        state = load_state(conn)
        now = datetime.now().astimezone()
        alerts: list[str] = []
        for t in targets:
            name = t["name"]
            ok, note = probe(t)
            prev = state.get(name) or {}
            was_ok = prev.get("ok")
            if ok:
                if was_ok is False:
                    started = prev.get("since") or now
                    down_min = int((now - started).total_seconds() / 60)
                    # 只给「已经报过故障」的那场发恢复：没到门槛的抖动不出声
                    if prev.get("alerted_at") is not None:
                        alerts.append(f"[恢复] {name}：已恢复（故障持续 {down_min} 分钟）")
                    save_state(conn, name, True, note, now, None)
                else:
                    save_state(conn, name, True, note, prev.get("since") or now, None)
                continue
            # 故障：没改过的沿用原来的起点，改过就从现在算
            since = prev.get("since") if was_ok is False else now
            alerted = prev.get("alerted_at") if was_ok is False else None
            down_min = (now - since).total_seconds() / 60 if since else 0
            # 只在这一场故障的第一次发信：alerted_at 记下来就不再重复
            if down_min >= DOWN_GRACE_MIN and alerted is None:
                alerts.append(f"[故障] {name}：已持续 {int(down_min)} 分钟（{note}）")
                alerted = now
            save_state(conn, name, False, note, since, alerted)
        # 目标清单里删掉的名字不再留着
        keep = {t["name"] for t in targets}
        with conn.cursor() as cur:
            cur.execute("DELETE FROM probe_status WHERE name <> ALL(%s)", (list(keep),))
    finally:
        conn.close()

    if not alerts:
        print("无变化")
        return 0
    body = "\n".join(alerts) + f"\n\n时间：{now:%Y-%m-%d %H:%M:%S}"
    ok, note = notify_sync(f"[NJUPT 探活] {len(alerts)} 条变化", body, mail=True, kind="notice")
    print(f"告警 {len(alerts)} 条 → 邮件{'成功' if ok else '失败: ' + note}")
    print(body)
    return 0 if ok else 1


async def job(_conn) -> dict:
    """包成调度作业。探活是同步实现且自己开连接，扔到线程里跑，不占调用方那条连接。"""
    code = await asyncio.to_thread(run_once)
    return {"action": "probe", "ok": code == 0}


def show() -> int:
    targets = load_targets()
    conn = db.connect()
    try:
        state = load_state(conn)
    finally:
        conn.close()
    print(f"目标 {len(targets)} 个")
    for t in targets:
        s = state.get(t["name"]) or {}
        mark = "正常" if s.get("ok") else ("故障" if s.get("ok") is False else "未知")
        since = s["since"].astimezone().strftime("%m-%d %H:%M") if s.get("since") else "—"
        print(f"  {t['name']:<12} {mark:<4} 起点 {since}  {s.get('note', '')}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="探活：一轮探测（定时任务用 --once）")
    parser.add_argument("--once", action="store_true", help="跑一轮并打印结果")
    parser.add_argument("--show", action="store_true", help="打印目标与上次结果")
    args = parser.parse_args()
    if args.show:
        return show()
    return run_once()


if __name__ == "__main__":
    sys.exit(main())
