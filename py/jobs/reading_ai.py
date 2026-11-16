"""读报的 AI 摘要：一次调用产出英文（50–100 词）与中文两段，各含介绍、细节、评论。"""

from __future__ import annotations

import json
import os

import httpx

from njupt import db
from njupt.config import CFG

SYS = """你在给一名中国大学生准备英文外刊的精读材料。输入是一篇 China Daily 的文章（标题、板块、正文）。
输出两段摘要，讲同一件事、用两种语言：
- 英文摘要总长 50 到 100 个单词，分三部分：intro 用一句话说清这篇文章讲了什么；detail 交代关键事实、数据与论点；comment 给出你的评价或评论，观点要明确、能引发讨论。
- 中文摘要同样是这三部分，与英文一一对应。中文不必逐句直译英文，但要覆盖同样的信息。
要求：
- 英文按句控制长度：intro 一句约 15 词，detail 三到四句合计约 55 词，comment 一句约 20 词，总共约 90 词。超过 100 词就是不合格。
- 只写文章里出现过的事实，不要编造数据、引语或背景。
- comment 针对文章本身的观点、论证或写法，不要写成空泛的「很有意义」。
- 不要输出标题、编号、markdown 或任何解释文字。

只输出 JSON：
{"en":{"intro":"","detail":"","comment":""},"zh":{"intro":"","detail":"","comment":""}}"""

MAX_INPUT = 8000
ATTEMPTS = 3
WORDS_MIN, WORDS_MAX = 50, 100
# 结构完整、只是词数越界时，离区间这么近就照用：缺一段摘要比多写二十个词糟糕得多
WORDS_TOLERANCE = 30


def _distance(words: int) -> int:
    if words < WORDS_MIN:
        return WORDS_MIN - words
    if words > WORDS_MAX:
        return words - WORDS_MAX
    return 0


def _cfg() -> dict:
    """摘要用 [summarize]，没配就沿用 [extract] 的模型与地址。"""
    base = CFG["extract"]
    own = CFG.get("summarize") or {}
    return {
        "model": own.get("model") or base["model"],
        "base_url": own.get("base_url") or base["base_url"],
        "timeout_sec": own.get("timeout_sec") or base.get("timeout_sec") or 180,
        "price_input_per_m": own.get("price_input_per_m") or base.get("price_input_per_m") or 0,
        "price_output_per_m": own.get("price_output_per_m") or base.get("price_output_per_m") or 0,
    }


def _text(value) -> str:
    return " ".join(str(value or "").split())


def _parse(content: str) -> dict | None:
    start, end = content.find("{"), content.rfind("}")
    for cand in (content, content[start : end + 1] if start >= 0 and end > start else ""):
        if not cand:
            continue
        try:
            data = json.loads(cand)
        except json.JSONDecodeError:
            continue
        if not isinstance(data, dict):
            continue
        out: dict[str, dict[str, str]] = {}
        for lang in ("en", "zh"):
            part = data.get(lang)
            if not isinstance(part, dict):
                continue
            out[lang] = {key: _text(part.get(key)) for key in ("intro", "detail", "comment")}
        if len(out) == 2 and all(out["en"].values()) and all(out["zh"].values()):
            return out
    return None


def _words(text: str) -> int:
    return len([word for word in text.replace("—", " ").split() if any(ch.isalpha() for ch in word)])


async def summarize(art: dict) -> tuple[dict, dict]:
    """返回 (摘要, usage)。

    英文词数不在 50–100 时重试，提示里给出具体目标词数；几轮下来仍越界，
    只要结构完整就取最接近区间的一份照用，另记一条事件——摘要缺一段比词数不准更糟。
    """
    cfg = _cfg()
    article = f"标题：{art.get('title', '')}\n板块：{art.get('section', '')}\n\n{art.get('body', '')}"[:MAX_INPUT]
    headers = {"Authorization": f"Bearer {os.environ['DEEPSEEK_API_KEY']}"}
    note = ""
    usage: dict = {}
    fallback: tuple[dict, dict, int] | None = None
    async with httpx.AsyncClient(timeout=cfg["timeout_sec"]) as client:
        for _ in range(ATTEMPTS):
            messages = [{"role": "system", "content": SYS}, {"role": "user", "content": article}]
            if note:
                messages.append({"role": "user", "content": note})
            payload = {
                "model": cfg["model"],
                "messages": messages,
                "response_format": {"type": "json_object"},
                "temperature": 0.3,
                "stream": False,
                # 这个模型会先输出 reasoning，也计入 max_tokens，给少了摘要会先被截断
                "max_tokens": 4000,
            }
            resp = await client.post(f"{cfg['base_url']}/chat/completions", json=payload, headers=headers)
            resp.raise_for_status()
            data = resp.json()
            usage = data.get("usage") or usage
            choice = data["choices"][0]
            if choice.get("finish_reason") == "length":
                note = "上一次输出被截断，请压缩措辞，仍然保持英文 50 到 100 词。"
                continue
            summary = _parse(choice["message"]["content"])
            if not summary:
                note = "上一次不是合法 JSON，请只输出约定的 JSON 结构。"
                continue
            en_words = _words(" ".join(summary["en"].values()))
            if WORDS_MIN <= en_words <= WORDS_MAX:
                return summary, usage
            if fallback is None or _distance(en_words) < _distance(fallback[2]):
                fallback = (summary, usage, en_words)
            if en_words > WORDS_MAX:
                note = (f"上一次英文摘要 {en_words} 词，超标了。压到 90 词左右："
                        "detail 只留最关键的两三条事实，comment 一句话收住，不要删掉任何一部分。")
            else:
                note = (f"上一次英文摘要只有 {en_words} 词，太短。补到 80 词左右："
                        "detail 补足关键事实与数据，不要注水。")
    if fallback is not None and _distance(fallback[2]) <= WORDS_TOLERANCE:
        summary, usage, en_words = fallback
        db.event("warn", "reading",
                 f"英文摘要 {en_words} 词，超出 {WORDS_MIN}–{WORDS_MAX} 词，按内容采用（差 {_distance(en_words)} 词）")
        return summary, usage
    raise ValueError(note or "摘要生成失败")


def record_usage(conn, usage: dict, model: str) -> None:
    cfg = _cfg()
    pin = int(usage.get("prompt_tokens") or 0)
    pout = int(usage.get("completion_tokens") or 0)
    cost = round(pin / 1e6 * cfg["price_input_per_m"] + pout / 1e6 * cfg["price_output_per_m"], 4)
    with conn.cursor() as cur:
        cur.execute(
            """INSERT INTO llm_usage (model, kind, prompt_tokens, output_tokens, messages_in, items_found, cost_yuan)
               VALUES (%s,'reading',%s,%s,0,0,%s)""",
            (model, pin, pout, cost),
        )
