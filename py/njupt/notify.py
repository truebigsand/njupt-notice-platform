"""通知：统一走控制台内部接口，通道实现与凭据只有一处（web/lib/channels.ts）。

采集端、推送、读报、探活都从这里发，不再各自实现一份转发。
"""

from __future__ import annotations

import asyncio
import json
import os
import urllib.request

CONSOLE = os.environ.get("CONSOLE_URL", "http://127.0.0.1:8100").rstrip("/")
CONSOLE_TOKEN = os.environ.get("CONSOLE_TOKEN", "")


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
                 kind: str = "console", markdown: str = "",
                 button: dict | None = None) -> tuple[bool, str]:
    """发一封（或一条）通知，返回指定通道的结果。

    markdown / button 只给支持富文本的通道用（QQ 官方机器人），其余通道仍看 text。
    """
    payload = {"subject": subject, "text": text, "html": html,
               "mail": mail, "qq": qq, "kind": kind}
    if uin is not None:
        payload["uin"] = uin
    if markdown:
        payload["markdown"] = markdown
    if button:
        payload["button"] = button
    try:
        res = await asyncio.to_thread(_post, payload)
    except Exception as e:
        return False, f"{type(e).__name__}: {e}"
    return _result(res, "mail" if mail else "qq")


def notify_sync(subject: str, text: str, *, html: str = "", mail: bool = False,
                qq: bool = False, uin: int | str | None = None,
                kind: str = "console", markdown: str = "",
                button: dict | None = None) -> tuple[bool, str]:
    """同步版本，给没有事件循环的调用方（探活、脚本）用。"""
    payload = {"subject": subject, "text": text, "html": html,
               "mail": mail, "qq": qq, "kind": kind}
    if uin is not None:
        payload["uin"] = uin
    if markdown:
        payload["markdown"] = markdown
    if button:
        payload["button"] = button
    try:
        res = _post(payload)
    except Exception as e:
        return False, f"{type(e).__name__}: {e}"
    return _result(res, "mail" if mail else "qq")


async def alert(conn, key: str, subject: str, body: str, cooldown_min: int = 60) -> None:
    """带冷却的告警：同一个 key 在冷却期内只发一次，避免同一件事刷屏。

    冷却只按发送成功（level=warn）的记录算。发送失败的记录是 error，
    不参与冷却，否则通道一挂就自己把自己静音一小时，故障反而没人知道。
    """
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
