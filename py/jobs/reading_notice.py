"""读报的内容块：一篇抓好的文章 + 摘要 → 传给控制台的语义负载。

叶子模块，不 import 包内其他文件。版式（字体、分隔线、引用块、卡片外壳）在
web/src/lib/channels/notice.ts 的渲染器里，Python 只负责把文章切成块。
"""

from __future__ import annotations

import re
from datetime import datetime
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Asia/Shanghai")
SECTIONS = {"culture": "文化", "opinion": "观点"}


def _http(value: str) -> str:
    """只放行 http(s)：链接与图片来自被抓页面或用户输入。"""
    v = (value or "").strip()
    return v if re.match(r"^https?://", v, re.I) else ""


def _summary_sections(summary: dict | None) -> list[dict]:
    out: list[dict] = []
    for lang, head in (("en", "ENGLISH SUMMARY"), ("zh", "中文摘要")):
        part = (summary or {}).get(lang) or {}
        blocks: list[dict] = []
        if part.get("intro"):
            blocks.append({"type": "lead", "text": part["intro"]})
        if part.get("detail"):
            blocks.append({"type": "para", "text": part["detail"]})
        if part.get("comment"):
            blocks.append({"type": "quote", "text": part["comment"]})
        if blocks:
            out.append({"label": head, "blocks": blocks})
    return out


def build_notice(art: dict, summary: dict | None = None) -> dict:
    """给 /api/notify 的 notice：只有内容块与几段文字，不含任何 HTML。"""
    day = (art.get("published_at") or datetime.now(TZ)).strftime("%m-%d")
    kicker = " · ".join(x for x in (SECTIONS.get(art["section"], art["section"]), day,
                                    f"{art.get('words', 0)} 词") if x)
    sections = _summary_sections(summary)
    body = [{"type": "para", "text": p} for p in art["body"].split("\n\n") if p.strip()]
    if body:
        sections.append({"label": "正文", "blocks": body})

    notice = {
        "kind": "reading",
        "push_kind": "reading",
        "title": art["title"],
        "kicker": kicker,
        "sections": sections,
        "url": _http(art["url"]),
    }
    cover = _http(art.get("image_url") or "")
    if cover:
        notice["cover"] = cover
    return notice
