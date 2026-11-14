"""采集主流程：连 OneBot11 协议端的正向 WS，收白名单群消息，打包抽成事项后入库。

任务执行器在 executor.py，落库细节在 store.py；这里只管「收到消息到交给落库」这一段。
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import psycopg
import websockets

from njupt import db
from njupt.config import CFG

from . import attach, extract, store

# 只有这些是真会自己好的：网络抖动、限流、模型输出不合规、数据库短暂断连。
# KeyError / TypeError 之类是代码或配置问题，重试三轮也不会变好，只会把消息堆进收件箱。
RETRYABLE = (httpx.HTTPError, psycopg.OperationalError, asyncio.TimeoutError, extract.ParseError)

TZ = ZoneInfo("Asia/Shanghai")
BUF: list[dict] = []
FLUSH_LOCK = asyncio.Lock()
LAST_SEQ: dict[int, int] = {}
WL: dict[int, str] = {}
CONN = None
BOT_UIN = None
MAX_LINKS_PER_BATCH = 10  # 一批消息最多抓几个链接页
MAX_ATTEMPTS = 3  # 同一批消息最多重试几次，超过就转入待重放收件箱
BATCH_LIMIT = int((CFG.get("collector") or {}).get("flush_max_messages") or 50)  # 缓冲满这么多条就先跑一轮


def text_of(segs) -> str:
    out = []
    for s in segs or []:
        t, d = s.get("type"), s.get("data") or {}
        if t == "text":
            out.append(d.get("text", ""))
        elif t == "image":
            out.append("[图片]")
        elif t == "file":
            out.append(f"[文件:{d.get('file', '')}]")
        elif t == "at":
            out.append(f"@{d.get('qq', '')}")
        elif t == "face":
            out.append("[表情]")
        elif t in ("reply", "forward"):
            continue
        else:
            out.append(f"[{t}]")
    return re.sub(r"\n{3,}", "\n\n", "".join(out)).strip()


def stamp(ts) -> str:
    return datetime.fromtimestamp(int(ts), TZ).strftime("%Y-%m-%d %H:%M:%S")


def refresh_whitelist(conn) -> None:
    global WL, LAST_SEQ
    WL, LAST_SEQ = store.whitelist(conn)


def as_entry(ev: dict, group_name: str = "") -> dict:
    """把一条 OneBot 群消息事件整理成抽取环节要的条目。实时与历史回溯共用。"""
    sender = ev.get("sender") or {}
    files = [
        {"name": (s.get("data") or {}).get("file", ""), "url": (s.get("data") or {}).get("url", "")}
        for s in (ev.get("message") or [])
        if s.get("type") == "file"
    ]
    text = text_of(ev.get("message"))
    return {
        "group_id": int(ev["group_id"]),
        "group_name": group_name or ev.get("group_name") or "",
        "sender_id": ev.get("user_id"),
        "sender_name": sender.get("card") or sender.get("nickname") or str(ev.get("user_id")),
        "time": stamp(ev.get("time")),
        "text": text,
        "files": [f for f in files if f["name"]],
        "links": [{"url": u} for u in attach.links(text)],
        "message_id": ev.get("message_id"),
    }


def restore(conn) -> int:
    """把上次没处理完的消息捞回缓冲：进程被杀、断电、崩溃后靠这张表续上。"""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT id, room_id, room_name, sender_id, sender_name, text, files, sent_at
               FROM inbox WHERE NOT taken AND platform = 'qq' ORDER BY id"""
        )
        rows = cur.fetchall()
    for r in rows:
        BUF.append({
            "group_id": r["room_id"],
            "group_name": r["room_name"] or "",
            "sender_id": r["sender_id"] or "",
            "sender_name": r["sender_name"] or "",
            "text": r["text"] or "",
            "files": r["files"] or [],
            "links": [{"url": u} for u in attach.links(r["text"] or "")],
            "time": r["sent_at"].astimezone(TZ).strftime("%Y-%m-%d %H:%M:%S"),
            "message_id": None,
            "_inbox_id": r["id"],
        })
    return len(rows)


def on_message(conn, ev: dict) -> None:
    """收一条群消息：先确保它进了缓冲，再去做可选的记账动作。

    顺序很重要：写库失败（库抖一下很常见）不能连带把消息本身弄丢。
    """
    gid = int(ev["group_id"])
    if gid not in WL:
        return
    # 这里只看"库里还没有名字"来决定要不要回填，必须先把结论记下来：
    # 下面一旦把名字写进 WL，再判断 WL.get(gid) 就永远是假了
    learned = not WL.get(gid) and bool(ev.get("group_name"))
    if learned:
        WL[gid] = ev["group_name"]
    try:
        entry = as_entry(ev, WL.get(gid) or "")
    except Exception as e:  # 畸形事件不该把整条接收链路带下去
        print(f"[msg] 消息格式无法解析，丢弃：{type(e).__name__}: {e}", flush=True)
        return
    BUF.append(entry)
    # 落一条到收件箱当 WAL：进程被 kill -9 或断电时，重启能把没处理完的捞回来。
    # 处理成功后会删掉；写失败只影响这一层的保护，消息本身已经在缓冲里了。
    try:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO inbox (platform, room_id, room_name, sender_id, sender_name,
                                      sent_at, text, files, taken)
                   VALUES ('qq', %s, %s, %s, %s, now(), %s, %s::jsonb, false)
                   RETURNING id""",
                (entry["group_id"], entry.get("group_name", ""), entry.get("sender_id", ""),
                 entry.get("sender_name", ""), entry.get("text", ""),
                 json.dumps(entry.get("files", []), ensure_ascii=False)),
            )
            entry["_inbox_id"] = cur.fetchone()["id"]
    except Exception as e:
        print(f"[msg] 写入待处理表失败，本次只留在内存缓冲：{type(e).__name__}: {e}", flush=True)
    # 以下都是记账，失败只影响"序号连续性"这类诊断信息，不影响消息本身
    try:
        if learned:
            with conn.cursor() as cur:
                cur.execute("UPDATE groups SET name = %s WHERE id = %s AND coalesce(name, '') = ''",
                            (ev["group_name"], gid))
        # 实测：message_seq 等于 message_id，逐条递增的序号是 real_seq
        seq = ev.get("real_seq")
        if seq is None:
            seq = ev.get("message_seq")
        if seq is not None:
            seq = int(seq)
            last = LAST_SEQ.get(gid)
            if last is not None and seq - last > 1:
                with conn.cursor() as cur:
                    cur.execute(
                        "INSERT INTO gaps (group_id, from_seq, to_seq, missing, note) VALUES (%s,%s,%s,%s,%s)",
                        (gid, last, seq, seq - last - 1, "序号跳变"),
                    )
            LAST_SEQ[gid] = seq
            store.set_last_seq(conn, gid, seq)
        db.touch_message(conn)
    except Exception as e:
        print(f"[msg] 记账失败（消息已入缓冲）：{type(e).__name__}: {e}", flush=True)


def park_to_inbox(batch: list[dict], reason: str) -> None:
    """多次重试仍失败的批次落到 inbox，供人工重放，不让它悄悄消失。

    自己开连接：走到这一步多半是因为库连不上，复用出问题的连接会一条都写不进去。
    """
    conn = None
    try:
        conn = db.connect()
    except Exception as e:
        print(f"[inbox] 连不上库，{len(batch)} 条消息无法存入收件箱：{type(e).__name__}: {e}", flush=True)
        for m in batch:  # 至少留一条可追溯的线索，正文不往日志里写
            n = len(m.get("text") or "")
            print(f"[inbox-lost] 群 {m.get('group_name')} {m.get('time')} {m.get('sender_name')}，正文 {n} 字", flush=True)
        return
    try:
        for m in batch:
            try:
                with conn.cursor() as cur:
                    cur.execute(
                        """INSERT INTO inbox (platform, room_id, room_name, sender_id, sender_name, sent_at, text, files)
                           VALUES ('qq', %s, %s, %s, %s, %s, %s, %s)""",
                        (
                            str(m.get("group_id") or ""), m.get("group_name") or "",
                            str(m.get("sender_id") or ""), m.get("sender_name") or "",
                            datetime.strptime(m["time"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=TZ),
                            m.get("text") or "",
                            json.dumps([{"name": f.get("name", "")} for f in m.get("files") or []], ensure_ascii=False),
                        ),
                    )
            except Exception as e:
                print(f"[inbox] 落库失败：{type(e).__name__}: {e}", flush=True)
        _log_safe(conn, "error", "extract",
                  f"{len(batch)} 条消息多次处理失败，已存入待重放收件箱：{reason[:200]}")
    finally:
        try:
            conn.close()
        except Exception:
            pass


def _log_safe(conn, level: str, source: str, message: str) -> None:
    """记事件不该成为新的失败点：库不可达时这里会抛，别让它盖掉调用方的恢复逻辑。"""
    try:
        db.log(conn, level, source, message)
    except Exception as e:
        print(f"[log] 记事件失败 {type(e).__name__}: {e}", flush=True)


async def flush(conn) -> None:
    """定时轮询和看板的「整理消息」都会调这里，用锁串起来。

    不加锁时两边会在 flush_batch 的第一个 await 处交错：一边已经把批次拿走，
    另一边读到空缓冲就回「缓冲是空的」，同时还会重复调用模型。
    """
    global BUF
    async with FLUSH_LOCK:
        if not BUF:
            return
        batch, BUF = BUF, []
        await flush_batch(conn, batch)


async def fill_content(batch: list[dict]) -> None:
    """把附件与链接内容取下来：文本附在消息上给模型看，附件原始字节留着入库。

    已经取过的（重试时）不再重下，避免一次限流就反复下载 8MB 附件。
    """
    left = MAX_LINKS_PER_BATCH
    for m in batch:
        for f in m.get("files") or []:
            if f.get("blob") is not None or f.get("fetched"):
                continue
            blob, text = await attach.fetch(f.get("name", ""), f.get("url", ""))
            f["fetched"] = True
            if blob:
                f["blob"] = blob
            if text:
                f["text"] = text
        for ln in m.get("links") or []:
            if ln.get("fetched"):
                continue
            if left <= 0:
                break
            left -= 1
            title, text = await attach.fetch_url(ln["url"])
            ln["fetched"] = True
            if text:
                ln["title"], ln["text"] = title, text


async def flush_batch(conn, batch: list[dict], usage_kind: str = "flush") -> None:
    try:
        cands = await asyncio.to_thread(store.recent_candidates, conn)
        settled = await asyncio.to_thread(store.settled_candidates, conn)
        await fill_content(batch)
        items, notes, files, usage = await extract.extract_items(batch, cands, settled)
    except Exception as e:  # 抽取失败不丢消息，放回缓冲下次重试
        attempts = max((m.get("attempts") or 0) for m in batch) + 1 if batch else 0
        for m in batch:
            m["attempts"] = attempts
        if not isinstance(e, RETRYABLE):
            # 重试不会让它变好，直接进收件箱并把原因写明显，别伪装成偶发失败
            await asyncio.to_thread(park_to_inbox, batch, f"抽取 {type(e).__name__}: {e}")
            _log_safe(conn, "error", "extract-fatal", f"{type(e).__name__}: {e}")
            print(f"[flush] 抽取遇到不可重试的错误，{len(batch)} 条转入收件箱：{type(e).__name__}: {e}", flush=True)
            return
        if attempts >= MAX_ATTEMPTS:
            await asyncio.to_thread(park_to_inbox, batch, f"抽取 {type(e).__name__}: {e}")
            _log_safe(conn, "error", "extract", f"抽取失败 {attempts} 次，{len(batch)} 条转入收件箱：{e}")
            print(f"[flush] 抽取失败 {attempts} 次，{len(batch)} 条转入待重放收件箱", flush=True)
            return
        BUF[:0] = batch  # 先退回缓冲，后面任何一步出错都不会把消息弄丢
        delay = min(30 * attempts, 300)
        _log_safe(conn, "error", "extract", f"{type(e).__name__}: {e}")
        print(f"[flush] 抽取失败（第 {attempts} 次），{len(batch)} 条退回缓冲，{delay} 秒后重试：{e}", flush=True)
        await asyncio.sleep(delay)
        return
    try:
        saved = await asyncio.to_thread(store.save, conn, batch, items, notes, files, usage, cands, usage_kind)
    except Exception as e:  # 落库失败全部回滚，消息退回缓冲重试
        attempts = max((m.get("attempts") or 0) for m in batch) + 1 if batch else 0
        for m in batch:
            m["attempts"] = attempts
        if attempts >= MAX_ATTEMPTS:
            await asyncio.to_thread(park_to_inbox, batch, f"落库 {type(e).__name__}: {e}")
            _log_safe(conn, "error", "save", f"落库失败 {attempts} 次，{len(batch)} 条转入收件箱：{e}")
            print(f"[flush] 落库失败 {attempts} 次，{len(batch)} 条转入待重放收件箱", flush=True)
            return
        BUF[:0] = batch  # 先退回缓冲，后面任何一步出错都不会把消息弄丢
        _log_safe(conn, "error", "save", f"{type(e).__name__}: {e}")
        print(f"[flush] 落库失败（第 {attempts} 次），{len(batch)} 条退回缓冲：{e}", flush=True)
        await asyncio.sleep(min(30 * attempts, 300))
        return
    # 这一批已经落库，把对应的待处理行删掉
    ids = [m["_inbox_id"] for m in batch if m.get("_inbox_id")]
    if ids:
        try:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM inbox WHERE id = ANY(%s)", (ids,))
        except Exception as e:
            print(f"[flush] 清理待处理表失败（下次启动会重放这几条）：{type(e).__name__}: {e}", flush=True)
    print(f"[flush] {len(batch)} 条消息 → {len(items)} 项 / {len(notes)} 条动态，新入库 {saved} 项", flush=True)


async def beats() -> None:
    """独立连接发心跳：连着 WS 但库断了也要能看出区别。"""
    conn = None
    while True:
        try:
            if conn is None or conn.closed:
                conn = await asyncio.to_thread(db.connect)
            await asyncio.to_thread(db.beat, conn, "collector",
                                    bot_uin=BOT_UIN, connected=CONN is not None)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"[beat] {e}", flush=True)
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
                conn = None
        await asyncio.sleep(30)


async def sync_groups(conn, extra: str | None) -> str:
    """按群号取群名与人数回填。名称为空的群会自动补，指令里的群号另外补一次。"""
    with conn.cursor() as cur:
        cur.execute("SELECT id FROM groups WHERE coalesce(name, '') = ''")
        todo = [r["id"] for r in cur.fetchall()]
    if extra and str(extra).lstrip("-").isdigit() and int(extra) not in todo:
        todo.append(int(extra))
    if not todo:
        return "没有需要同步的群"
    url = CFG["ingest"]["ob_ws_url"]
    token = os.environ.get("OB_TOKEN", "")
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    done: list[str] = []
    async with websockets.connect(url, additional_headers=headers, open_timeout=15) as ws:
        for gid in todo:
            await ws.send(json.dumps({"action": "get_group_info", "params": {"group_id": gid}, "echo": f"g{gid}"}))
            while True:
                ev = json.loads(await asyncio.wait_for(ws.recv(), timeout=20))
                if ev.get("echo") == f"g{gid}":
                    break
            data = ev.get("data") or {}
            if ev.get("status") != "ok" or not data:
                db.log(conn, "warn", "group", f"群 {gid} 取不到信息，机器人可能不在该群")
                print(f"[group] {gid} 取不到信息，机器人可能不在该群", flush=True)
                done.append(f"{gid} 取不到信息（机器人可能不在该群）")
                continue
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE groups SET name = %s, members = %s WHERE id = %s",
                    (data.get("group_name") or "", data.get("member_count"), gid),
                )
            db.log(conn, "info", "group", f"群 {gid} 已同步：{data.get('group_name')}（{data.get('member_count')} 人）")
            print(f"[group] 已同步 {gid} {data.get('group_name')} {data.get('member_count')} 人", flush=True)
            done.append(f"{gid} → {data.get('group_name')}（{data.get('member_count')} 人）")
    return "；".join(done)


async def analyze_history(conn, days: int) -> None:
    """回溯白名单群最近的历史消息再抽一次，用于补齐停机期间的通知。"""
    cutoff = (datetime.now(TZ) - timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S")
    url = CFG["ingest"]["ob_ws_url"]
    token = os.environ.get("OB_TOKEN", "")
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    batch: list[dict] = []
    async with websockets.connect(url, additional_headers=headers, open_timeout=15) as ws:

        async def call(action: str, params: dict, echo: str) -> dict:
            await ws.send(json.dumps({"action": action, "params": params, "echo": echo}))
            while True:
                ev = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
                if ev.get("echo") == echo:
                    return ev.get("data") or {}

        for gid, gname in list(WL.items()):
            data = await call("get_group_msg_history", {"group_id": gid, "count": 100}, f"h{gid}")
            msgs = data.get("messages") or []
            kept = 0
            for ev in msgs:
                ev.setdefault("group_id", gid)
                entry = as_entry(ev, gname)
                if entry["time"] < cutoff:
                    continue
                batch.append(entry)
                kept += 1
            print(f"[history] 群 {gid} 取到 {len(msgs)} 条，近 {days} 天内有 {kept} 条", flush=True)
    if not batch:
        db.log(conn, "info", "history", f"近 {days} 天没有可分析的历史消息")
        print(f"[history] 近 {days} 天没有可分析的历史消息", flush=True)
        return
    await flush_batch(conn, batch, usage_kind="history")
    db.log(conn, "info", "history", f"分析近 {days} 天历史：{len(batch)} 条消息")


async def flusher() -> None:
    """按批处理周期处理缓冲；看板上的按钮走任务通道即时执行，不经过这里。

    自己持有连接：数据库抖动只会让这一路重连，不会把 WS 一起带走。
    """
    interval = CFG["collector"]["flush_interval_sec"]
    last = time.monotonic()
    conn = None
    while True:
        try:
            if conn is None or conn.closed:
                conn = await asyncio.to_thread(db.connect)
            await asyncio.sleep(30)
            await asyncio.to_thread(refresh_whitelist, conn)  # 兜底，正常由任务通道即时刷新
            if time.monotonic() - last >= interval or len(BUF) >= BATCH_LIMIT:
                last = time.monotonic()
                await flush(conn)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"[flush] 本轮失败，5 秒后重连：{type(e).__name__}: {e}", flush=True)
            if conn is not None:
                try:
                    await asyncio.to_thread(conn.close)
                except Exception:
                    pass
            conn = None
            await asyncio.sleep(5)


async def consume() -> None:
    global CONN, BOT_UIN
    url = CFG["ingest"]["ob_ws_url"]
    token = os.environ.get("OB_TOKEN", "")
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    delay = 5
    down_since = None
    last_err_log = 0.0
    conn = None
    while True:
        try:
            if conn is None or conn.closed:
                conn = await asyncio.to_thread(db.connect)
            async with websockets.connect(url, additional_headers=headers, ping_interval=30, max_size=32 << 20) as ws:
                CONN = ws
                delay = 5
                print(f"[ws] 已连接 {url}", flush=True)
                if down_since:
                    try:
                        await asyncio.to_thread(
                            db.log, conn, "info", "ws",
                            f"连接恢复，中断约 {int((time.monotonic() - down_since) / 60)} 分钟")
                    except Exception:
                        pass
                    down_since = None
                async for raw in ws:
                    ev = json.loads(raw)
                    if ev.get("post_type") == "meta_event":
                        if ev.get("meta_event_type") == "lifecycle":
                            try:
                                await ws.send(json.dumps({"action": "get_login_info", "echo": "who"}))
                            except Exception:
                                pass
                        continue
                    if ev.get("echo") == "who":
                        BOT_UIN = (ev.get("data") or {}).get("user_id")
                        print(f"[ws] 机器人 {BOT_UIN}", flush=True)
                        await asyncio.to_thread(db.beat, conn, "collector",
                                                bot_uin=BOT_UIN, connected=True)
                        continue
                    if ev.get("post_type") == "message" and ev.get("message_type") == "group":
                        if conn is None or conn.closed:
                            # 连不上库也要把消息收进缓冲：先断开 WS 会让停机期间的消息彻底丢失
                            try:
                                conn = await asyncio.to_thread(db.connect)
                            except Exception as e:
                                print(f"[msg] 库暂时连不上，只入缓冲：{type(e).__name__}: {e}", flush=True)
                                conn = None
                        await asyncio.to_thread(on_message_safe, conn, ev)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"[ws] 断开：{type(e).__name__}: {e}", flush=True)
            now = time.monotonic()
            if down_since is None:
                down_since = now
            if now - last_err_log > 600:  # 同类错误最多每 10 分钟记一条，避免淹掉真实故障
                try:
                    await asyncio.to_thread(db.log, conn, "error", "ws", f"{type(e).__name__}: {e}")
                except Exception:
                    pass
                last_err_log = now
            if conn is not None and conn.closed:  # 数据路断了就换一条，别拿坏连接重试
                conn = None
        finally:
            CONN = None
        await asyncio.sleep(delay)
        delay = min(delay * 2, 60)


def on_message_safe(conn, ev: dict) -> None:
    """在数据库线程里跑收消息的写库动作；消息已先入缓冲，这里失败只影响记账。"""
    try:
        on_message(conn, ev)
    except Exception as e:
        print(f"[msg] 记账失败（消息已入缓冲）：{type(e).__name__}: {e}", flush=True)
