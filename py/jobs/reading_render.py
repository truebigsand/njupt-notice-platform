"""读报的版式：一篇抓好的文章 + 摘要 → (纯文本, HTML)。

叶子模块，不 import 本包其他文件。TZ 与 SECTIONS 放在这里是因为
render 要用它们拼日期和板块名，而 reading.py 反过来 import 本模块。
"""

from __future__ import annotations

import html as html_mod
import re
from datetime import datetime
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Asia/Shanghai")
SECTIONS = {"culture": "文化", "opinion": "观点"}

FONT = ("-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB',"
        "'Microsoft YaHei',sans-serif")
RULE = "─" * 18


def _http_url(value: str) -> str:
    """只放行 http(s)：标题/图片/链接都来自被抓页面或用户输入，不能直接拼进 HTML。"""
    v = (value or "").strip()
    return v if re.match(r"^https?://", v, re.I) else ""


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
