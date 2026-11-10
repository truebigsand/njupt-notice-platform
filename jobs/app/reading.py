"""读报：抓 China Daily 的 Culture / Opinion，按天选一篇、永久去重，发邮件。

规则（与需求一致）：
- 当天发布的候选优先，池内随机；当天不足则回溯往期未推过的；
- 排除无正文、正文不足 150 词、以及抽取后仍疑似残篇者，正文不截断；
- 同一 URL 永久只推一次，失败不标记为已推；
- 每天 18:30 触发，未成功每 10 分钟重试，当天结束仍未成功发一封告警邮件，不跨日补发。
"""

from __future__ import annotations

import asyncio
import html as html_mod
import json
import os
import random
import re
import urllib.request
from datetime import datetime, timedelta
from html.parser import HTMLParser
from zoneinfo import ZoneInfo

import httpx

from . import db
from .config import CFG

TZ = ZoneInfo("Asia/Shanghai")
CONSOLE = os.environ.get("CONSOLE_URL", "http://127.0.0.1:8100").rstrip("/")
CONSOLE_TOKEN = os.environ.get("CONSOLE_TOKEN", "")
BASE = "https://www.chinadaily.com.cn"
SECTIONS = {"culture": "文化", "opinion": "观点"}
UA = {"User-Agent": "Mozilla/5.0 (compatible; njupt-console/0.1; +https://console.example.com)"}
MIN_WORDS = 150
MAX_FETCH = 24          # 一轮最多抓多少篇；按板块平分，避免前一个板块吃满预算
MAX_PAGES = 5           # 分页文章最多跟几页（正文跨页，须拼接）
LEAK_RATIO = 0.25       # 没被采纳的长段落占正文比例超过它，就算疑似残篇

_LINK_RE = re.compile(r'href="([^"]*/a/\d{6}/\d{2}/WS[0-9a-zA-Z]+\.html)"')
_PAGE_RE = re.compile(r'href="[^"]*?/([0-9a-zA-Z]+)_(\d+)\.html"')   # 分页链接
_TITLE_RE = re.compile(r"<h1[^>]*>(.*?)</h1>", re.S)
_TIME_RE = re.compile(r"(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})")
_TAG_RE = re.compile(r"<[^>]+>")

# 正文定位：原先用 '<div id="Content">(.*?)</div>\s*</div>' 非贪婪正则，遇到嵌套 div 就在第一个
# 相邻闭合处收尾，抽残了也照样入库发送。这里改成按嵌套层级收集 <p>，再校验是否抽全。
_BLOCK_TAGS = {"div", "article", "section", "main", "td"}
_CHROME_RE = re.compile(r"nav|foot|copyright|related|sidebar|share|comment|advert|banner|recommend|"
                        r"photo|pic|list|menu|header|crumb|search|qrcode|social|tool|other|more", re.I)
_SEP_RE = re.compile(r"^[-—\s]*$")


class _ScopeParser(HTMLParser):
    """把每个 <p> 同时记到它的所有祖先容器上，便于比较哪一块才是正文。"""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        # 第 0 层代表整页，之后每层是一个块级容器
        self.frames = [{"tag": "", "attrs": {}, "depth": 0, "texts": [], "words": 0, "imgs": []}]
        self.closed: list[dict] = []
        self._buf: list[str] | None = None
        self._depth = 0
        self._skip = 0

    def handle_starttag(self, tag: str, attrs) -> None:
        a = dict(attrs)
        if tag in ("script", "style"):
            self._skip += 1
        elif tag in _BLOCK_TAGS:
            self.frames.append({"tag": tag, "attrs": a, "depth": len(self.frames),
                                "texts": [], "words": 0, "imgs": []})
        elif tag == "p":
            self._buf, self._depth = [], len(self.frames)
        elif tag == "br" and self._buf is not None:
            self._buf.append(" ")
        elif tag == "img":
            src = str(a.get("src") or "")
            if src:
                for f in self.frames:
                    f["imgs"].append(src)

    def handle_data(self, data: str) -> None:
        if self._buf is not None and not self._skip:
            self._buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style"):
            self._skip = max(0, self._skip - 1)
        elif tag == "p" and self._buf is not None:
            text = re.sub(r"\s+", " ", "".join(self._buf)).strip()
            self._buf = None
            if text and not _SEP_RE.match(text):
                n = _words(text)
                for f in self.frames[: self._depth]:
                    f["texts"].append(text)
                    f["words"] += n
        elif tag in _BLOCK_TAGS and len(self.frames) > 1 and self.frames[-1]["tag"] == tag:
            self.closed.append(self.frames.pop())


def _label(f: dict) -> str:
    a = f["attrs"]
    return f"{f['tag']} {a.get('id') or ''} {a.get('class') or ''}"


def _extract(page: str) -> tuple[list[str], list[str], bool, str]:
    """返回 (正文段落, 配图, 是否疑似残篇, 说明)。"""
    p = _ScopeParser()
    p.feed(page)
    p.close()
    groups = p.frames[1:] + p.closed            # 没闭合的容器也要参与比较
    note = ""
    cands = [f for f in groups if f["words"] and not _CHROME_RE.search(_label(f))]
    block = None
    if cands:
        top = max(f["words"] for f in cands)
        # 词数接近最大值的容器里取最深的一个：既避开外层 wrapper 带来的侧栏，又不丢正文
        block = max((f for f in cands if f["words"] >= top * 0.9), key=lambda f: f["depth"])
    ided = [f for f in groups if (f["attrs"].get("id") or "").lower() == "content"]
    scope = block
    if ided:
        c = max(ided, key=lambda f: f["words"])
        # 有 #Content 就以它为准；只有它明显只覆盖一部分正文（且兜底块本身够长）才换块
        if block is None or block["words"] < MIN_WORDS or c["words"] >= block["words"] * 0.5:
            scope = c
        elif c["words"]:
            note = f"#Content 只抽到 {c['words']} 词，改用最大正文块 {block['words']} 词"
    if scope is None:                            # 连块级容器都没有（很老的模板），退回整页
        scope = p.frames[0]
        note = "页面没有块级正文容器，退回整页"
    taken = set(scope["texts"])
    leaked = [t for t in p.frames[0]["texts"] if t not in taken and len(t) >= 40]
    leak_words = sum(_words(t) for t in leaked)
    incomplete = bool(scope["words"]) and len(leaked) >= 2 and \
        leak_words >= max(40, scope["words"] * LEAK_RATIO)
    if incomplete:
        note = f"正文 {scope['words']} 词，另有 {len(leaked)} 段/{leak_words} 词没纳入"
    elif not scope["texts"] and not note:
        note = "页面没有正文段落（多半是图片稿）"
    return scope["texts"], scope["imgs"], incomplete, note


def _text(raw: str) -> str:
    return html_mod.unescape(_TAG_RE.sub("", raw)).replace("\xa0", " ").strip()


def _words(body: str) -> int:
    return len([w for w in re.split(r"\s+", body) if re.search(r"[A-Za-z0-9]", w)])


def norm_url(url: str) -> str:
    url = url.split("#", 1)[0].split("?", 1)[0]
    if url.startswith("//"):
        return "https:" + url
    if url.startswith("/"):
        return BASE + url
    return url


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
        cur.execute("""SELECT r.url FROM reading_sends p JOIN reading_articles r ON r.id = p.reading_id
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


def render(art: dict) -> tuple[str, str]:
    """返回 (纯文本, HTML)。"""
    link = _http_url(art["url"])
    text = f"{art['title']}\n\n{art['body']}\n\n原文：{link}\n"
    image = _http_url(art.get("image_url") or "")
    img = f'<p><img src="{html_mod.escape(image, quote=True)}" alt="" style="max-width:100%"></p>' if image else ""
    paras = "".join(f"<p>{html_mod.escape(p)}</p>" for p in art["body"].split("\n\n") if p.strip())
    html = (f'<h2>{html_mod.escape(art["title"])}</h2>{img}{paras}'
            f'<p><a href="{html_mod.escape(link, quote=True)}">原文链接</a></p>')
    return text, html


def save_reading(conn, art: dict) -> int:
    with conn.cursor() as cur:
        cur.execute("""INSERT INTO reading_articles (url, section, title, published_at, words, body, image_url)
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
        cur.execute("INSERT INTO reading_sends (reading_id, kind, ok, note) VALUES (%s,%s,%s,%s)",
                    (reading_id, kind, ok, note[:500]))


def _post(payload: dict) -> dict:
    """发通知统一走控制台内部接口：通道实现与凭据只有一处。"""
    req = urllib.request.Request(f"{CONSOLE}/api/notify", data=json.dumps(payload).encode("utf-8"), method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("X-Internal-Token", CONSOLE_TOKEN)
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def _result(res: dict, channel: str) -> tuple[bool, str]:
    part = (res.get("channels") or {}).get(channel) or {}
    return bool(part.get("ok")), str(part.get("note") or "")


async def notify(subject: str, text: str, *, html: str = "", mail: bool = False,
                 kind: str = "reading") -> tuple[bool, str]:
    """发一封（或一条）通知，返回指定通道的结果。"""
    payload = {"subject": subject, "text": text, "html": html, "mail": mail, "kind": kind}
    try:
        res = await asyncio.to_thread(_post, payload)
    except Exception as e:
        return False, f"{type(e).__name__}: {e}"
    return _result(res, "mail" if mail else "qq")


async def send_one(conn, art: dict, kind: str = "daily") -> tuple[bool, str]:
    rid = save_reading(conn, art)
    text, html = render(art)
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
        cur.execute("SELECT 1 FROM reading_sends WHERE kind='daily' AND ok AND sent_at::date = %s LIMIT 1",
                    (datetime.now(TZ).date(),))
        return cur.fetchone() is not None


def _last_attempt(conn) -> datetime | None:
    with conn.cursor() as cur:
        cur.execute("SELECT max(sent_at) AS t FROM reading_sends WHERE kind = 'daily'")
        row = cur.fetchone()
        return row["t"] if row and row["t"] else None


def _alerted_today(conn) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM reading_sends WHERE kind='alert' AND sent_at::date = %s LIMIT 1",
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
