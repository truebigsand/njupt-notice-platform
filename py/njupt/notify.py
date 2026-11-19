"""通知：统一走控制台内部接口，通道实现与凭据只有一处（web/lib/channels.ts）。

采集端、推送、读报、探活都从这里发，不再各自实现一份转发。
"""

from __future__ import annotations

import asyncio
import json
import os
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

CONSOLE = os.environ.get("CONSOLE_URL", "http://127.0.0.1:8100").rstrip("/")
CONSOLE_TOKEN = os.environ.get("CONSOLE_TOKEN", "")

TZ = ZoneInfo("Asia/Shanghai")
QUIET_TEXT = "周日–周四 23:30 至次日 07:00"


def quiet_now(now: datetime | None = None) -> bool:
    """免打扰时段内不发告警。周五、周六两晚不静默。

    覆盖白天起始于 23:30 的那半边（周日至周四），以及跨过午夜的另半边
    （周一至周五 07:00 之前）。
    """
    now = now or datetime.now(TZ)
    day = now.weekday()          # 0=周一 … 6=周日
    minutes = now.hour * 60 + now.minute
    if day in (6, 0, 1, 2, 3) and minutes >= 23 * 60 + 30:
        return True
    return day in (0, 1, 2, 3, 4) and minutes < 7 * 60


def _post(payload: dict, timeout: int = 40) -> dict:
    """调控制台内部接口；失败抛异常，由调用方转成 (False, 说明)。"""
    req = urllib.request.Request(
        f"{CONSOLE}/api/notify", data=json.dumps(payload).encode("utf-8"), method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("X-Internal-Token", CONSOLE_TOKEN)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def _result(res: dict, channel: str) -> tuple[bool, str]:
    part = (res.get("channels") or {}).get(channel) or {}
    return bool(part.get("ok")), str(part.get("note") or "")


async def notify(subject: str, text: str, *, html: str = "", mail: bool = False,
                 qq: bool = False, uin: int | str | None = None,
                 kind: str = "console", notice: dict | None = None) -> tuple[bool, str]:
    """发一封（或一条）通知，返回指定通道的结果。

    notice 是结构化内容（kind/items/notes/url），各通道自己渲染成纯文本、Markdown 或 HTML；
    不给 notice 时按 raw 处理，直接用 text / html。
    """
    payload = {"subject": subject, "text": text, "html": html,
               "mail": mail, "qq": qq, "kind": kind}
    if uin is not None:
        payload["uin"] = uin
    if notice:
        payload["notice"] = notice
    try:
        res = await asyncio.to_thread(_post, payload)
    except Exception as e:
        return False, f"{type(e).__name__}: {e}"
    return _result(res, "mail" if mail else "qq")


def notify_sync(subject: str, text: str, *, html: str = "", mail: bool = False,
                qq: bool = False, uin: int | str | None = None,
                kind: str = "console", notice: dict | None = None) -> tuple[bool, str]:
    """同步版本，给没有事件循环的调用方（探活、脚本）用。"""
    payload = {"subject": subject, "text": text, "html": html,
               "mail": mail, "qq": qq, "kind": kind}
    if uin is not None:
        payload["uin"] = uin
    if notice:
        payload["notice"] = notice
    try:
        res = _post(payload)
    except Exception as e:
        return False, f"{type(e).__name__}: {e}"
    return _result(res, "mail" if mail else "qq")


async def alert(conn, key: str, subject: str, body: str, cooldown_min: int = 60) -> None:
    """带冷却的告警：同一个 key 在冷却期内只发一次，避免同一件事刷屏。

    冷却只按发送成功（level=warn）的记录算。发送失败的记录是 error，
    不参与冷却，否则通道一挂就自己把自己静音一小时，故障反而没人知道。

    免打扰时段内整条跳过：不发送、也不记冷却，时段一结束照常再报。
    """
    if quiet_now():
        print(f"[alert] {QUIET_TEXT} 免打扰，{subject} 推迟", flush=True)
        return
    source = f"alert:{key}"
    with conn.cursor() as cur:
        cur.execute(
            """SELECT 1 FROM events
               WHERE source = %s AND level = 'warn' AND ts > now() - make_interval(mins => %s)
               LIMIT 1""",
            (source, cooldown_min),
        )
        if cur.fetchone():
            return
    ok, note = await notify(subject, body, mail=True, kind="notice")
    from . import db
    db.log(conn, "warn" if ok else "error", source, f"{subject} / {note}")
