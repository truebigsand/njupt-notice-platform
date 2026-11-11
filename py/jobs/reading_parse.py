"""China Daily 正文抽取：纯解析，不碰网络与数据库。

原来和抓取、调度挤在同一个文件里，改解析规则要在 async IO 代码之间翻找。
"""

from __future__ import annotations

import html as html_mod
import re
from html.parser import HTMLParser

BASE = "https://www.chinadaily.com.cn"
MIN_WORDS = 150
LEAK_RATIO = 0.25       # 没被采纳的长段落占正文比例超过它，就算疑似残篇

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
