"""通知通道：QQ 私聊（OneBot v11 WS）与邮件。全系统唯一实现。

其它程序要发通知走 `POST /api/notify`（内部令牌），不要复制这里的代码与凭据。
"""

from __future__ import annotations

import asyncio
import json
import smtplib
from email.header import Header
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr

import websockets

from .config import CFG

TIMEOUT = 25


def conf() -> dict:
    return dict(CFG.get("channels") or {})


def name_for(kind: str) -> str:
    """按用途取发件显示名：读报用「读报」、看板提醒用「通知平台」、其余用默认。"""
    c = conf()
    return str(c.get(f"from_name_{kind}") or c.get("from_name") or "NJUPT 控制台")


def _flag(v) -> bool:
    return str(v).strip().lower() in ("1", "true", "yes", "on")


async def send_qq(text: str, uin=None) -> tuple[bool, str]:
    """给一个 QQ 号发私聊（默认取配置里的收件人）。"""
    c = conf()
    url = str(c.get("qq_url") or "").strip()
    if not url:
        return False, "QQ 通道未配置"
    target = uin or c.get("qq_default_uin")
    if not target:
        return False, "没有收件 QQ 号"
    headers = {"Authorization": f"Bearer {c['qq_token']}"} if c.get("qq_token") else {}
    try:
        async with websockets.connect(url, additional_headers=headers, open_timeout=10) as ws:
            await ws.send(json.dumps({
                "action": "send_private_msg",
                "params": {"user_id": int(target), "message": text},
                "echo": "console",
            }))
            while True:
                ev = json.loads(await asyncio.wait_for(ws.recv(), timeout=TIMEOUT))
                if ev.get("echo") == "console":
                    ok = ev.get("status") == "ok" or ev.get("retcode") == 0
                    return ok, json.dumps(ev, ensure_ascii=False)[:300]
    except Exception as e:
        return False, f"{type(e).__name__}: {e}"


def send_mail(subject: str, text: str, html: str = "", kind: str = "console") -> tuple[bool, str]:
    c = conf()
    host, user, pwd = str(c.get("smtp_host") or ""), str(c.get("smtp_user") or ""), str(c.get("smtp_password") or "")
    if not (host and user and pwd):
        return False, "邮件通道未配置"
    to = str(c.get("smtp_to") or user)
    port = int(c.get("smtp_port") or 587)
    use_ssl = _flag(c.get("smtp_ssl"))
    name = name_for(kind)
    if html:
        msg: MIMEMultipart | MIMEText = MIMEMultipart("alternative")
        msg.attach(MIMEText(text, "plain", "utf-8"))
        msg.attach(MIMEText(html, "html", "utf-8"))
    else:
        msg = MIMEText(text, "plain", "utf-8")
    msg["Subject"] = Header(subject, "utf-8")
    msg["From"] = formataddr((str(Header(name, "utf-8")), user))
    msg["To"] = to
    try:
        server = smtplib.SMTP_SSL(host, port, timeout=TIMEOUT) if use_ssl else smtplib.SMTP(host, port, timeout=TIMEOUT)
        with server:
            if not use_ssl:
                server.starttls()
            server.login(user, pwd)
            server.sendmail(user, [to], msg.as_string())
        return True, f"ok · From={name} <{user}>"
    except Exception as e:
        return False, f"{type(e).__name__}: {e}"


async def notify(subject: str, text: str, *, html: str = "", qq: bool = False,
                 mail: bool = False, uin=None, kind: str = "console") -> dict:
    """按需发 QQ / 邮件，返回每通道结果。kind 决定邮件的发件显示名。"""
    out: dict[str, tuple[bool, str]] = {}
    if qq:
        out["qq"] = await send_qq(text, uin)
    if mail:
        out["mail"] = await asyncio.to_thread(send_mail, subject, text, html, kind)
    return out
