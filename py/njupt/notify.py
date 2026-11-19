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


async def alert(conn, key: str, subject: str, body: str, *,
                since=None, cooldown_min: int = 60) -> None:
    """一次故障只发一封：状态没变就不再发。

    since 传「这次故障的起点」（比如采集端最后一次心跳、探活最后一次上报）。
    那条起点之后已经发过同 key 的告警，就认为还在同一场故障里，直接返回。
    不给 since 时退回按冷却时间判，冷却只算发送成功的记录（level=warn），
    发送失败的记 error、不参与冷却，否则通道一挂就自己把自己静音。
    """
    source = f"alert:{key}"
    with conn.cursor() as cur:
        if since is not None:
            cur.execute(
                "SELECT 1 FROM events WHERE source = %s AND level = 'warn' AND ts > %s LIMIT 1",
                (source, since),
            )
        else:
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
