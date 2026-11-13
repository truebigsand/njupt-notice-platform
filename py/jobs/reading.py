"""读报：抓 China Daily 的 Culture / Opinion，按天选一篇、永久去重，发邮件。

规则（与需求一致）：
- 当天发布的候选优先，池内随机；当天不足则回溯往期未推过的；
- 排除无正文、正文不足 150 词、以及抽取后仍疑似残篇者，正文不截断；
- 同一 URL 永久只推一次，失败不标记为已推；
- 每天 18:30 触发，未成功每 10 分钟重试，当天结束仍未成功发一封告警邮件，不跨日补发。

正文抽取在 reading_parse.py。
"""

from __future__ import annotations

import asyncio
import html as html_mod
import random
import re
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
from psycopg.types.json import Jsonb

from njupt import db
from njupt.config import CFG
from njupt.notify import notify

from . import reading_ai
from .reading_parse import (BASE, MIN_WORDS, _SEP_RE, _extract, _text, _words,  # noqa: F401
                            norm_url)

TZ = ZoneInfo("Asia/Shanghai")
SECTIONS = {"culture": "文化", "opinion": "观点"}
UA = {"User-Agent": "Mozilla/5.0 (compatible; njupt-console/0.1; +https://console.example.com)"}
MAX_FETCH = 24          # 一轮最多抓多少篇；按板块平分，避免前一个板块吃满预算
MAX_PAGES = 5           # 分页文章最多跟几页（正文跨页，须拼接）

_LINK_RE = re.compile(r'href="([^"]*/a/\d{6}/\d{2}/WS[0-9a-zA-Z]+\.html)"')
_PAGE_RE = re.compile(r'href="[^"]*?/([0-9a-zA-Z]+)_(\d+)\.html"')   # 分页链接
_TITLE_RE = re.compile(r"<h1[^>]*>(.*?)</h1>", re.S)
_TIME_RE = re.compile(r"(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})")


def sections() -> list[str]:
    want = (CFG.get("reading") or {}).get("sections") or ["culture"]
    return [s for s in want if s in SECTIONS]


async def list_links(client: httpx.AsyncClient, section: str) -> list[str]:
    r = await client.get(f"{BASE}/{section}", headers=UA, timeout=20)
    r.raise_for_status()
    seen: list[str] = []
    for m in _LINK_RE.finditer(r.text):
        u = norm_url(m.group(1))
        if u not in seen:
            seen.append(u)
    return seen


async def fetch_article(client: httpx.AsyncClient, url: str, section: str) -> dict:
    r = await client.get(url, headers=UA, timeout=25)
    r.raise_for_status()
    page = r.text
    title = _text(_TITLE_RE.search(page).group(1)) if _TITLE_RE.search(page) else ""
    tm = _TIME_RE.search(page)
    published = None
    if tm:
        try:
            published = datetime.strptime(tm.group(1), "%Y-%m-%d %H:%M").replace(tzinfo=TZ)
        except ValueError:
            published = None
    paras, imgs, incomplete, note = _extract(page)

    # 长文分页：续排页放在 WS<id>_2.html、_3.html…，正文要拼起来才完整；图片稿的分页抽不到段落，跳过即可
    base = url.rsplit(".html", 1)[0]
    stem = base.rsplit("/", 1)[-1]
    pages = max((int(n) for s, n in _PAGE_RE.findall(page) if s == stem), default=1)
    if pages > 1:
        merged = 1
        for n in range(2, min(pages, MAX_PAGES) + 1):
            try:
                r2 = await client.get(f"{base}_{n}.html", headers=UA, timeout=25)
            except Exception:
                break
            if r2.status_code != 200:
                break
            more, imgs2, _, _ = _extract(r2.text)
            add = [t for t in more if t not in paras]
            if add:
                paras = paras + add
                imgs = imgs + imgs2
                merged += 1
        if merged > 1:
            note = f"{note}；合并 {merged} 页".lstrip("；")

    body = "\n\n".join(p for p in paras if len(p) > 30 or (p and not _SEP_RE.match(p)))
    return {"url": url, "section": section, "title": title, "published_at": published,
            "body": body.strip(), "words": _words(body), "image_url": (imgs[0] if imgs else ""),
            "incomplete": incomplete, "note": note}


def pushed_urls(conn) -> set[str]:
    with conn.cursor() as cur:
        cur.execute("""SELECT r.url FROM sends p JOIN articles r ON r.id = p.reading_id
                       WHERE p.kind = 'daily' AND p.ok""")
        return {row["url"] for row in cur.fetchall()}


async def pick(conn, client: httpx.AsyncClient, *, exclude: set[str] | None = None,
               log: bool = True) -> dict | None:
    """挑一篇未推过的文章；当天优先，池内随机。并发抓取，够数就停。"""
    done = pushed_urls(conn) | (exclude or set())
    today = datetime.now(TZ).date()
    fresh: list[dict] = []
    old: list[dict] = []
    skipped: list[str] = []
    secs = sections() or ["culture"]
    per_section = max(5, MAX_FETCH // len(secs))     # 每个板块各自一份预算
    limiter = asyncio.Semaphore(4)

    async def one(url: str, section: str) -> dict | None:
        async with limiter:
            try:
                return await fetch_article(client, url, section)
            except Exception:
                return None

    for section in secs:
        links = await list_links(client, section)
        todo = [u for u in links if u not in done][:per_section]
        for art in await asyncio.gather(*(one(u, section) for u in todo)):
            if art is None:
                continue
            url = art["url"]
            if art["incomplete"]:               # 抽残的宁可跳过，也不静默入库发送
                if log:
                    db.event("warn", "reading", f"跳过疑似残篇 {url}：{art['note']}")
                continue
            if art["words"] < MIN_WORDS or not art["title"]:
                reason = art["note"] or "正文仅 %d 词" % art["words"]
                skipped.append(f"{url.rsplit('/', 1)[-1]}（{reason}）")
                continue
            (fresh if (art["published_at"] and art["published_at"].date() == today) else old).append(art)
    if skipped and log:
        db.event("info", "reading", f"跳过 {len(skipped)} 篇：{'；'.join(skipped)[:600]}")
    pool = fresh or old
    if not pool:
        return None
    return random.choice(pool)


def subject_of(art: dict) -> str:
    day = (art["published_at"] or datetime.now(TZ)).strftime("%m-%d")
    return f"[China Daily] {day} · {SECTIONS.get(art['section'], art['section'])} · {art['title']}"


def _http_url(value: str) -> str:
    """只放行 http(s)：标题/图片/链接都来自被抓页面或用户输入，不能直接拼进 HTML。"""
    v = (value or "").strip()
    return v if re.match(r"^https?://", v, re.I) else ""


FONT = ("-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB',"
        "'Microsoft YaHei',sans-serif")
RULE = "─" * 18


def _esc(value: str) -> str:
    return html_mod.escape(value or "", quote=True)


def _hr() -> str:
    return '<hr style="border:0;border-top:1px solid #dfe3e8;margin:22px 0">'


def _label(text: str) -> str:
    return f'<div style="margin:0 0 10px;font-size:12px;letter-spacing:.14em;color:#8b949e">{_esc(text)}</div>'


def _summary_html(summary: dict | None) -> str:
    """摘要三部分用不同呈现：介绍加粗、细节正文、评论左侧竖线引用。"""
    if not summary:
        return ""
    blocks: list[str] = []
    for lang, head in (("en", "ENGLISH SUMMARY"), ("zh", "中文摘要")):
        part = summary.get(lang) or {}
        rows: list[str] = []
        if part.get("intro"):
            rows.append(f'<p style="margin:0 0 12px;font-size:17px;font-weight:600;line-height:1.65">{_esc(part["intro"])}</p>')
        if part.get("detail"):
            rows.append(f'<p style="margin:0 0 12px;color:#374151">{_esc(part["detail"])}</p>')
        if part.get("comment"):
            rows.append(
                '<p style="margin:0;padding:10px 14px;border-left:3px solid #d0d7de;background:#f6f8fa;'
                f'color:#374151">{_esc(part["comment"])}</p>'
            )
        if rows:
            blocks.append(_label(head) + "".join(rows))
    return f"{_hr()}".join(["", *blocks]) if blocks else ""


def render(art: dict, summary: dict | None = None) -> tuple[str, str]:
    """返回 (纯文本, HTML)。版式：抬头 → 摘要（英/中）→ 正文，块之间用分隔线。"""
    link = _http_url(art["url"])
    day = (art.get("published_at") or datetime.now(TZ)).strftime("%m-%d")
    meta = " · ".join(x for x in (SECTIONS.get(art["section"], art["section"]), day,
                                  f"{art.get('words', 0)} 词") if x)

    # 纯文本：块之间用横线分隔，摘要的评论前面加「评论：」
    parts: list[str] = [art["title"], meta, link, "", RULE, ""]
    for lang, head in (("en", "English summary"), ("zh", "中文摘要")):
        part = (summary or {}).get(lang) or {}
        rows: list[str] = []
        if part.get("intro"):
            rows.append(part["intro"])
        if part.get("detail"):
            rows.append(part["detail"])
        if part.get("comment"):
            rows.append(f"评论：{part['comment']}")
        if rows:
            parts += [head, ""]
            for row in rows:
                parts += [row, ""]
            parts += [RULE, ""]
    parts += ["正文", "", *art["body"].split("\n\n"), "", RULE, "", f"原文：{link}", ""]
    text = "\n".join(parts)

    image = _http_url(art.get("image_url") or "")
    cover = (f'<p style="margin:0 0 20px"><img src="{_esc(image)}" alt="" '
             'style="max-width:100%;border-radius:8px;display:block"></p>') if image else ""
    paras = "".join(f'<p style="margin:0 0 14px">{_esc(p)}</p>' for p in art["body"].split("\n\n") if p.strip())
    html = (
        '<div style="margin:0;padding:24px 12px;background:#f5f6f8">'
        f'<div style="max-width:680px;margin:0 auto;padding:30px 28px;background:#ffffff;'
        f'border:1px solid #e6e8ec;border-radius:10px;font:16px/1.75 {FONT};color:#1f2328">'
        f'<div style="font-size:12px;letter-spacing:.12em;color:#8b949e">{_esc(meta)}</div>'
        f'<h1 style="margin:8px 0 16px;font-size:23px;line-height:1.45;font-weight:700">{_esc(art["title"])}</h1>'
        f"{cover}"
        f"{_summary_html(summary)}"
        f"{_hr()}"
        '<div style="margin:0 0 12px;font-size:12px;letter-spacing:.14em;color:#8b949e">正文</div>'
        f"{paras}"
        f"{_hr()}"
        '<p style="margin:0;font-size:13px;color:#8b949e">原文 '
        f'<a href="{_esc(link)}" style="color:#2563eb;text-decoration:none">{_esc(link.split("//")[-1].split("/")[0])}</a></p>'
        "</div></div>"
    )
    return text, html


def save_reading(conn, art: dict) -> int:
    with conn.cursor() as cur:
        cur.execute("""INSERT INTO articles (url, section, title, published_at, words, body, image_url)
                       VALUES (%s,%s,%s,%s,%s,%s,%s)
                       ON CONFLICT (url) DO UPDATE SET
                         section = EXCLUDED.section, title = EXCLUDED.title,
                         published_at = EXCLUDED.published_at, words = EXCLUDED.words,
                         body = EXCLUDED.body, image_url = EXCLUDED.image_url
                       RETURNING id""",
                    (art["url"], art["section"], art["title"], art["published_at"],
                     art["words"], art["body"], art["image_url"]))
        return cur.fetchone()["id"]


def mark(conn, reading_id, kind: str, ok: bool, note: str = "") -> None:
    with conn.cursor() as cur:
        cur.execute("INSERT INTO sends (reading_id, kind, ok, note) VALUES (%s,%s,%s,%s)",
                    (reading_id, kind, ok, note[:500]))


async def ensure_summary(conn, reading_id: int, art: dict) -> dict | None:
    """同一篇只算一次；生成失败不阻断发送，留一条事件方便事后查。"""
    with conn.cursor() as cur:
        cur.execute("SELECT summary_en, summary_zh FROM articles WHERE id = %s", (reading_id,))
        row = cur.fetchone()
    if row and row["summary_en"] and row["summary_zh"]:
        return {"en": row["summary_en"], "zh": row["summary_zh"]}
    try:
        summary, usage = await reading_ai.summarize(art)
    except Exception as e:
        db.event("warn", "reading", f"摘要生成失败 {type(e).__name__}: {e}")
        return None
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE articles SET summary_en = %s, summary_zh = %s, summary_at = now() WHERE id = %s",
            (Jsonb(summary["en"]), Jsonb(summary["zh"]), reading_id),
        )
    reading_ai.record_usage(conn, usage, reading_ai._cfg()["model"])
    return summary


async def preview_summary(art: dict) -> dict | None:
    """预览用：不写库、不记用量，只把将要随邮件发出的摘要算出来。"""
    try:
        summary, _ = await reading_ai.summarize(art)
        return summary
    except Exception as e:
        db.event("warn", "reading", f"预览摘要失败 {type(e).__name__}: {e}")
        return None


async def send_one(conn, art: dict, kind: str = "daily") -> tuple[bool, str]:
    rid = save_reading(conn, art)
    summary = await ensure_summary(conn, rid, art)
    text, html = render(art, summary)
    ok, note = await notify(subject_of(art), text, html=html, mail=True, kind="reading")
    mark(conn, rid, kind, ok, note)
    db.event("info" if ok else "error", "reading",
             f"{kind} {art['url']} → {'成功' if ok else '失败: ' + note}")
    return ok, note


async def try_send(conn, *, kind: str = "daily") -> tuple[bool, str, dict | None]:
    async with httpx.AsyncClient(follow_redirects=True) as client:
        art = await pick(conn, client)
        if art is None:
            return False, "没有可用的候选文章", None
        ok, note = await send_one(conn, art, kind)
        return ok, note, art


async def send_url(conn, url: str) -> tuple[bool, str, dict | None]:
    async with httpx.AsyncClient(follow_redirects=True) as client:
        art = await fetch_article(client, norm_url(url), "culture")
        if art["incomplete"]:
            return False, f"抓取结果疑似不完整（{art['note']}），未发送", art
        if not art["title"] or art["words"] < MIN_WORDS:
            return False, f"抓取到的正文不足（{art['words']} 词），未发送", art
        ok, note = await send_one(conn, art, "manual")
        return ok, note, art


async def preview(conn) -> dict | None:
    """只挑不写：不发送、不落库、不记事件。"""
    async with httpx.AsyncClient(follow_redirects=True) as client:
        return await pick(conn, client, log=False)


def _sent_today(conn) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM sends WHERE kind='daily' AND ok AND sent_at::date = %s LIMIT 1",
                    (datetime.now(TZ).date(),))
        return cur.fetchone() is not None


def _last_attempt(conn) -> datetime | None:
    with conn.cursor() as cur:
        cur.execute("SELECT max(sent_at) AS t FROM sends WHERE kind = 'daily'")
        row = cur.fetchone()
        return row["t"] if row and row["t"] else None


def _alerted_today(conn) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM sends WHERE kind='alert' AND sent_at::date = %s LIMIT 1",
                    (datetime.now(TZ).date(),))
        return cur.fetchone() is not None


async def tick() -> dict:
    """跑一轮调度判断：到点且今天没发过就发；失败每 10 分钟重试；23:55 仍未成功则告警。

    每轮单独取连接：数据库重启或连接被断，下一轮自然恢复，不会卡死在半死状态。
    返回本轮做了什么，供 timer 模式打印到 journal。
    """
    cfg = CFG.get("reading") or {}
    at = str(cfg.get("send_at") or "18:30")
    conn = None
    result = {"action": "idle", "ok": None, "note": ""}
    try:
        hh, mm = (int(x) for x in at.split(":"))
    except ValueError:  # 配置被写坏时不要每轮崩一次，退回默认值并留痕
        hh, mm = 18, 30
    try:
        conn = db.connect()
        db.beat(conn, 4, "读报定时", note=at)
        now = datetime.now(TZ)
        if (now.hour, now.minute) >= (hh, mm) and not _sent_today(conn):
            if now.hour == 23 and now.minute >= 55:
                # 定时器每 5 分钟一轮，23:59 那一次不存在，所以用 23:55 兜底
                if not _alerted_today(conn):
                    last = _last_attempt(conn)
                    mok, mnote = await notify(
                        "[读报] 今天没能发出",
                        f"今天（{now:%Y-%m-%d}）的读报未能发出。\n最后一次尝试：{last or '无'}\n"
                        f"按约定不跨日补发，明天 {hh:02d}:{mm:02d} 继续。", mail=True)
                    mark(conn, None, "alert", mok, mnote)
                    db.event("warn", "reading", f"当天未发出，告警邮件：{'成功' if mok else mnote}")
                    result = {"action": "alert", "ok": mok, "note": mnote}
            else:
                last = _last_attempt(conn)
                if last is None or (now - last.astimezone(TZ)) >= timedelta(minutes=10):
                    ok, note, art = await try_send(conn)
                    result = {"action": "send", "ok": ok, "note": note,
                              "title": (art or {}).get("title", "")}
    except Exception as e:
        db.event("error", "reading", f"调度异常 {type(e).__name__}: {e}")
        result = {"action": "error", "ok": False, "note": f"{type(e).__name__}: {e}"}
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    return result


async def scheduler() -> None:
    while True:
        await tick()
        await asyncio.sleep(60)


def _brief(art: dict | None) -> dict | None:
    if not art:
        return None
    return {
        "title": art.get("title", ""),
        "section": SECTIONS.get(art.get("section", ""), art.get("section", "")),
        "published_at": str(art.get("published_at") or ""),
        "words": art.get("words", 0),
        "url": art.get("url", ""),
        "subject": subject_of(art),
    }


def _main() -> None:
    import argparse
    import json

    parser = argparse.ArgumentParser(description="读报：预览 / 立即发送 / 按 URL 发送 / 定时器一轮")
    parser.add_argument("--preview", action="store_true", help="只挑不写，打印候选")
    parser.add_argument("--send", action="store_true", help="立即发一篇（manual）")
    parser.add_argument("--url", help="按链接发送")
    parser.add_argument("--once", action="store_true", help="跑一轮调度判断（timer 用）")
    args = parser.parse_args()

    async def run() -> dict:
        if args.once:
            return await tick()
        conn = db.connect()
        try:
            if args.preview:
                art = await preview(conn)
                return {"ok": bool(art), "article": _brief(art),
                        "body": (art or {}).get("body", "")[:2400]}
            if args.url:
                ok, note, art = await send_url(conn, args.url)
                return {"ok": ok, "note": note, "article": _brief(art)}
            ok, note, art = await try_send(conn, kind="manual")
            return {"ok": ok, "note": note, "article": _brief(art)}
        finally:
            conn.close()

    print(json.dumps(asyncio.run(run()), ensure_ascii=False))


if __name__ == "__main__":
    _main()
