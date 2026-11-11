"""调 DeepSeek 把一批群消息抽成事项。"""

import json
import os
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx

from njupt.config import CFG

TZ = ZoneInfo("Asia/Shanghai")

SYS = """你在帮一名大学生把 QQ 群里的通知维护成一份待办清单。
输入分两部分：先是「已有事项」——已经入库的近期事项（编号、标题、主题、截止、提交方式、说明摘要、所在群），后面是一批新的群消息。
你的任务是把这批消息并入已有事项、或建新事项，输出「这次要写入的事项」。
只处理「需要这名学生知晓或行动」的内容：报名、选课、考试、作业提交、讲座、会议、材料、缴费、签到、调课、停课、领书等；忽略纯闲聊、表情、寒暄、与本学生无关的内容。宁可多写一条，也不要漏掉任何带时间、截止或需要行动的通知。
消息可能带附件，附件正文会以「（附件「文件名」的内容）」的段落给出。附件里的通知与消息正文同等对待，截止时间等细节优先采用附件里的表述。
消息里的网页链接（如公众号文章）正文会以「（链接「标题」的内容）」的段落给出，同样与消息正文同等对待——通知的细节常常只写在链接里。
每条消息开头的「群:」是这条消息实际所在群的名字与群号，由系统给出、准确可信。消息里说「此群／该群／本群」时指的就是它；不要拿消息里出现的院系、班级、活动名称自己拼一个群名写进标题。

每条要写入的事项输出这些字段：
- id: 这条消息说的正是「已有事项」或「已完成或已忽略的事项」里的某一条时，填它的编号（整数）；不是任何一条就填 null，表示新建。指向已完成/已忽略的那条时，系统只会记下这次重发，不会改动它，所以你照常给出完整字段即可。
- topic: 这件事的规范化主题词，2 到 6 个字的名词短语，不要含日期、数字、修饰语（例如「教材选用」「年级大会」「助学贷款材料」）。同一件事无论谁来转发、怎么措辞，topic 必须一样
- title: 一句话标题，不超过 40 字。要写清「做什么 + 得到什么／为了什么」，消息里的具体物品、活动、讲座名、金额、地点不要省略——「加入QQ群领取活动纪念品」比「加入QQ群」有用得多
- due_at: 截止时间，ISO 格式 YYYY-MM-DDTHH:MM:SS；只有日期时用当天 23:59:59；确实没有时间就 null。
  原文写了具体时刻就原样采用，不要自行改成别的时刻。
  只给出月日时，按该条消息所属年份补齐；若补齐后的日期早于消息时间，则取下一年。不要凭"当前年份"想当然。
- submit_method: 提交或参与方式（如"学习通提交""交至辅导员""扫码报名"），未知则空串
- detail: 补充说明，一到两句
- attachments: 相关附件文件名数组，没有则 []
- confidence: 0 到 1，你对"这是一条真实通知"的把握
- source_index: 该事项来自第几条新消息（用输入里的方括号序号，整数）

判断是否同一件事看事件本身，不看措辞：同一个活动、同一份材料、同一门课的同一项安排、同一次缴费，即使标题长短不同、群不同、发送人不同、这次只提到其中一个细节，也算同一件事。宁可更新已有事项，也不要为同一件事再建一条；只有确实是两件不同的事才分开。同一件事在几条消息里重复出现，只输出一条。

更新已有事项时：title/topic/due_at/detail/submit_method 给更新后的完整值；这批消息没有提到的字段照抄原有值，不要改写、不要删掉原有信息；detail 可以在原有说明上补充。due_at 只有新消息明确给出或明确修正时才改，否则照抄原值。已有事项的说明在列表里是截断的，补充时以你看到的摘要为准，不要凭想象扩写。

只输出 JSON：{"items": [...], "notes": [...], "files": [...]}，不要任何解释文字。没有事项时 items 给空数组。

notes 用来填每日摘要里的「其余动态」：这批消息里若有不属于待办、但值得知道的内容（停课、放假、成绩公布、群内安排变动、重要提醒），用一句话概括成一条 note，字段为 text 与 source_index；没有就给空数组。

files 用来给附件配说明：输入里出现过的每个附件都写一条，字段为 name（文件名，与输入里「附件「…」」中的名字完全一致）、summary（一到两句：这是什么文件、和这名学生有什么关系、里面有哪些时间或要求）、item_topic（这个附件对应 items 里哪条事项的 topic，必须与那条事项的 topic 完全一致；确实不属于任何事项就给空串）。附件常常和通知正文不在同一条消息里，按内容判断归属，不要只看相邻。只写输入里确实出现的附件，没有就给空数组。"""


def _render(batch: list[dict], candidates: list[dict] | None = None,
            settled: list[dict] | None = None) -> str:
    out = [f"今天是 {datetime.now(TZ).strftime('%Y-%m-%d')}。下面每条的方括号序号用于 source_index。"]
    if candidates:
        out.append("已有事项（已经入库；说明为截断摘要）：")
        for c in candidates:
            due = c["due_at"].strftime("%Y-%m-%d %H:%M") if c.get("due_at") else "无截止"
            method = (c.get("submit_method") or "").strip() or "无"
            detail = (c.get("detail") or "").strip().replace("\n", " ")[:100]
            out.append(f"  #{c['id']} {c['title']}｜主题 {c['topic']}｜截止 {due}｜方式 {method}｜群 {c['group_name']}｜说明 {detail}")
        out.append("")
    if settled:
        out.append("已完成或已忽略的事项（这批消息若说的是其中一件，id 填它的编号即可，系统只记录这次重发）：")
        for c in settled:
            out.append(f"  #{c['id']} {c['title']}｜主题 {c['topic']}｜{ '已完成' if c['status'] == 'done' else '已忽略' }")
        out.append("")
    for i, m in enumerate(batch):
        block = f"[{i}] 群:{m['group_name']}({m['group_id']}) 发送者:{m['sender_name']} 时间:{m['time']}\n{m['text']}"
        for f in m.get("files") or []:
            if f.get("text"):
                block += f"\n\n（附件「{f['name']}」的内容）\n{f['text']}"
            else:
                block += f"\n（另有附件「{f['name']}」，内容未能解析）"
        for ln in m.get("links") or []:
            if ln.get("text"):
                block += f"\n\n（链接「{ln.get('title') or ln['url']}」的内容）\n{ln['text']}"
        out.append(block)
    return "\n\n".join(out)


class ParseError(ValueError):
    """模型输出不是可用的 JSON 结果。调用方要把它当失败处理，不能当「没有事项」。"""


def _parse(content: str) -> dict:
    start, end = content.find("{"), content.rfind("}")
    for cand in (content, content[start : end + 1] if start >= 0 and end > start else ""):
        if not cand:
            continue
        try:
            d = json.loads(cand)
        except json.JSONDecodeError:
            continue
        if not isinstance(d, dict):
            continue
        # 约定必须带 items 字段。只有别的键（例如 {"error": ...}）说明模型没按格式回答，
        # 那种情况要按解析失败重试，不能当成「这批消息没有通知」把整批吞掉。
        if "items" not in d:
            continue
        items = d.get("items")
        return {
            "items": items if isinstance(items, list) else [],
            "notes": d.get("notes") if isinstance(d.get("notes"), list) else [],
            "files": d.get("files") if isinstance(d.get("files"), list) else [],
        }
    raise ParseError(f"模型输出无法解析（{len(content)} 字符）：{content[:200]!r}")


async def extract_items(batch: list[dict], candidates: list[dict] | None = None,
                        settled: list[dict] | None = None) -> tuple[list[dict], list[dict], list[dict], dict]:
    cfg = CFG["extract"]
    body = {
        "model": cfg["model"],
        "messages": [
            {"role": "system", "content": SYS},
            {"role": "user", "content": _render(batch, candidates, settled)},
        ],
        "response_format": {"type": "json_object"},
        "temperature": 0.1,
        "stream": False,
        "max_tokens": 8000,
    }
    headers = {"Authorization": f"Bearer {os.environ['DEEPSEEK_API_KEY']}"}
    async with httpx.AsyncClient(timeout=cfg["timeout_sec"]) as client:
        resp = await client.post(f"{cfg['base_url']}/chat/completions", json=body, headers=headers)
        resp.raise_for_status()
        data = resp.json()
    choice = data["choices"][0]
    if choice.get("finish_reason") == "length":
        # 输出被截断时 JSON 可能刚好在一个完整括号处结束，解析会「成功」但少一批事项，
        # 下游会当成模型认为没有而静默丢弃。按失败处理，让它重试或进收件箱。
        raise ParseError("模型输出被 max_tokens 截断")
    content = choice["message"]["content"]
    parsed = _parse(content)
    return parsed["items"], parsed["notes"], parsed["files"], data.get("usage", {})
