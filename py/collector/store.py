"""事项落库：去重匹配、指纹、事务写入。只碰数据，不碰 WS 与网络。"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime
from zoneinfo import ZoneInfo

from njupt import db
from njupt.config import CFG

TZ = ZoneInfo("Asia/Shanghai")


# ---------------------------------------------------------------- 白名单与序号

def whitelist(conn) -> tuple[dict[int, str], dict[int, int]]:
    with conn.cursor() as cur:
        cur.execute("SELECT id, name, last_seq FROM notice_groups WHERE enabled ORDER BY id")
        rows = cur.fetchall()
    return ({r["id"]: r["name"] for r in rows}, {r["id"]: r["last_seq"] for r in rows if r["last_seq"] is not None})


def set_last_seq(conn, gid: int, seq: int) -> None:
    with conn.cursor() as cur:
        cur.execute("UPDATE notice_groups SET last_seq = %s WHERE id = %s", (seq, gid))


def ensure_groups(conn, ids) -> None:
    with conn.cursor() as cur:
        for gid in ids:
            cur.execute("INSERT INTO notice_groups (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (gid,))


# ---------------------------------------------------------------- 相似度

def norm(s: str) -> str:
    return re.sub(r"[\s\W_]+", "", s or "").lower()


def bigrams(s: str) -> set[str]:
    return {s[i : i + 2] for i in range(len(s) - 1)} or {s}


def dice(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    A, B = bigrams(a), bigrams(b)
    return 2 * len(A & B) / (len(A) + len(B))


def fingerprint(topic: str, due_day: str) -> str:
    return hashlib.sha256(f"{norm(topic)}|{due_day}".encode()).hexdigest()[:32]


def similar_item(conn, topic: str, due) -> int | None:
    """同一件事换个说法转发时，靠主题词相似度并回已有事项。"""
    key = norm(topic)
    if not key:
        return None
    with conn.cursor() as cur:
        cur.execute(
            """SELECT id, topic FROM notice_items
               WHERE created_at > now() - interval '60 days'
                 AND coalesce(due_at::date, date '1970-01-01') = coalesce(%s::date, date '1970-01-01')
               ORDER BY id DESC LIMIT 200""",
            (due,),
        )
        best, score = None, 0.0
        for r in cur.fetchall():
            s = dice(key, norm(r["topic"]))
            if s > score:
                best, score = r["id"], s
    return best if score >= 0.6 else None


def recent_candidates(conn) -> list[dict]:
    """交给抽取环节的待办事项：近期未完成/已过期的，供模型判断更新还是新建。"""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT id, title, topic, due_at, submit_method, detail, group_name FROM notice_items
               WHERE created_at > now() - interval '60 days' AND status IN ('new', 'expired')
               ORDER BY id DESC LIMIT 80"""
        )
        return cur.fetchall()


def settled_candidates(conn) -> list[dict]:
    """已完成/已忽略的事项：只给 id 与标题，让模型认出「这件事已经做过」，别为它新建条目。"""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT id, title, topic, status FROM notice_items
               WHERE status IN ('done', 'ignored')
                 AND coalesce(updated_at, created_at) > now() - interval '60 days'
               ORDER BY updated_at DESC LIMIT 40"""
        )
        return cur.fetchall()


def parse_due(s):
    """模型给的是北京时间字面量，补上时区再入库，避免被当成 UTC。"""
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt.replace(tzinfo=TZ) if dt.tzinfo is None else dt.astimezone(TZ)


def pick_item(items: list[dict], it) -> tuple[dict | None, float]:
    """在重跑结果里挑回原来那条：先按 topic 精确对上，再按字面重合度挑最像的。"""
    same = [x for x in items if x.get("topic") and x.get("topic") == it["topic"]]
    if same:
        return same[0], 1.0
    if not items:
        return None, 0.0
    if len(items) == 1:
        return items[0], 1.0

    def score(x: dict) -> float:
        old = set(it["topic"] + it["title"])
        new = set((x.get("topic") or "") + str(x.get("title") or ""))
        return len(old & new) / max(len(old), 1)

    best = max(items, key=score)
    return best, score(best)


# ---------------------------------------------------------------- 整批写入

def save(conn, batch: list[dict], items: list[dict], notes: list[dict], files: list[dict], usage: dict,
         candidates: list[dict] | None = None, usage_kind: str = "flush") -> int:
    """整批写入一个事务：中途失败全部回滚，调用方把消息退回缓冲重试。"""
    cfg = CFG["extract"]
    pin = usage.get("prompt_tokens", 0)
    pout = usage.get("completion_tokens", 0)
    saved = 0
    by_id = {c["id"]: c for c in (candidates or [])}
    sums = {f["name"]: (f.get("summary") or "").strip() for f in files if f.get("name")}
    belongs = {f["name"]: (f.get("item_topic") or "").strip() for f in files if f.get("name")}
    topic_item: dict[str, int] = {}
    with conn.transaction():
        with conn.cursor() as cur:  # 用库上的时间做基准，避免两端时钟差
            cur.execute("SELECT now() AS t")
            started = cur.fetchone()["t"]
        for it in items:
            title = (it.get("title") or "").strip()
            if not title:
                continue
            topic = (it.get("topic") or title).strip()
            idx = it.get("source_index")
            src = batch[idx] if isinstance(idx, int) and 0 <= idx < len(batch) else batch[0]
            atts = [a for a in (it.get("attachments") or []) if a] or [f["name"] for f in src.get("files", [])]
            due = parse_due(it.get("due_at"))
            f = fingerprint(topic, due.strftime("%Y-%m-%d") if due else "")
            msg_time = datetime.strptime(src["time"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=TZ)
            # 模型给 id 就按它更新已有事项；没给或对不上才走消息、指纹、相似度兜底
            item_id = None
            eid = it.get("id")
            if isinstance(eid, str) and eid.strip().isdigit():
                eid = int(eid.strip())
            existing = by_id.get(eid) if isinstance(eid, int) else None
            # 模型也可能指向候选池外的旧事项（已完成、已忽略的）。那种情况只补一条来源，
            # 不改状态也不改字段：通知确实又发了一次，但事情早就做完了。
            settled = None
            if existing is None and isinstance(eid, int):
                with conn.cursor() as cur:
                    cur.execute(
                        """SELECT id, title, topic, status FROM notice_items WHERE id = %s AND status IN ('done', 'ignored')""",
                        (eid,),
                    )
                    settled = cur.fetchone()
            if settled is not None:
                item_id = settled["id"]
                topic_item.setdefault(topic, item_id)
                with conn.cursor() as cur:
                    cur.execute(
                        """INSERT INTO notice_item_sources (item_id, group_id, group_name, sender_name, message_id, message_time, snapshot)
                           VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (item_id, message_id) DO NOTHING""",
                        (item_id, src["group_id"], src["group_name"], src["sender_name"],
                         src.get("message_id"), msg_time, src["text"]),
                    )
                print(f"[save] #{item_id} 已{settled['status']}，只补来源", flush=True)
                continue
            if existing is not None:
                item_id = existing["id"]
                # 空串视为「这批消息没提供」，不能拿它抹掉原有内容
                new_title = title or existing["title"]
                new_topic = topic or existing["topic"]
                new_detail = (it.get("detail") or "").strip() or existing["detail"]
                new_method = (it.get("submit_method") or "").strip() or existing["submit_method"]
                new_due = due if due is not None else existing["due_at"]
                # 指纹按最终采用的截止时间算：模型这次没重申截止时，due 是 None，
                # 用 due 算出来的指纹会和真实截止不符，后面就只能靠相似度兜底。
                new_f = fingerprint(new_topic, new_due.strftime("%Y-%m-%d") if new_due else "")
                with conn.cursor() as cur:
                    # 改了主题或截止就重算指纹，否则唯一索引挡不住后续同事件的重复行。
                    # 新指纹若已被别的事项占用就保留原值：硬写会违反唯一约束，把整批事务带回滚。
                    # 已过期的事项如果新截止还没到，改回待办——延期通知是最常见的一类。
                    cur.execute(
                        """UPDATE notice_items
                              SET title = %s, topic = %s, due_at = %s, detail = %s,
                                  submit_method = %s,
                                  fingerprint = CASE WHEN EXISTS (
                                      SELECT 1 FROM notice_items WHERE fingerprint = %s AND id <> %s
                                    ) THEN fingerprint ELSE %s END,
                                  status = CASE WHEN status = 'expired' AND %s::timestamptz > now()
                                                THEN 'new' ELSE status END,
                                  updated_at = now()
                            WHERE id = %s""",
                        (new_title, new_topic, new_due, new_detail, new_method,
                         new_f, item_id, new_f, new_due, item_id),
                    )
                    cur.execute(
                        """INSERT INTO system_events (level, source, message)
                           VALUES ('info', 'item-edit', %s)""",
                        (json.dumps({
                            "id": item_id, "before": {
                                "title": existing["title"], "topic": existing["topic"],
                                "due_at": str(existing["due_at"] or ""),
                                "detail": existing["detail"], "submit_method": existing["submit_method"],
                            },
                            "after": {
                                "title": new_title, "topic": new_topic, "due_at": str(new_due or ""),
                                "detail": new_detail, "submit_method": new_method,
                            },
                        }, ensure_ascii=False),),
                    )
                print(f"[save] 更新 #{item_id} {new_title[:20]}", flush=True)
            mid = src.get("message_id")
            if item_id is None and mid is not None:
                with conn.cursor() as cur:
                    cur.execute(
                        """SELECT s.item_id FROM notice_item_sources s JOIN notice_items i ON i.id = s.item_id
                           WHERE s.message_id = %s AND i.created_at < %s LIMIT 1""",
                        (mid, started),
                    )
                    row = cur.fetchone()
                item_id = row["item_id"] if row else None
            if item_id is None:
                with conn.cursor() as cur:
                    cur.execute("SELECT id FROM notice_items WHERE fingerprint = %s", (f,))
                    row = cur.fetchone()
                item_id = row["id"] if row else similar_item(conn, topic, due)
            if item_id is None:
                with conn.cursor() as cur:
                    cur.execute(
                        """INSERT INTO notice_items (fingerprint, topic, title, snapshot, group_id, group_name, sender_id, sender_name,
                                              due_at, submit_method, detail, attachments, confidence, message_id, message_time)
                           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                           RETURNING id""",
                        (
                            f, topic, title, src["text"], src["group_id"], src["group_name"], src.get("sender_id"),
                            src["sender_name"], due, it.get("submit_method") or "", it.get("detail") or "",
                            json.dumps(atts, ensure_ascii=False), it.get("confidence"), src.get("message_id"), msg_time,
                        ),
                    )
                    item_id = cur.fetchone()["id"]
                saved += 1
            if due is not None:
                with conn.cursor() as cur:  # 合并到旧事项时，补上原来没有的截止时间
                    cur.execute("UPDATE notice_items SET due_at = %s WHERE id = %s AND due_at IS NULL", (due, item_id))
            topic_item.setdefault(topic, item_id)
            with conn.cursor() as cur:
                cur.execute(
                    """INSERT INTO notice_item_sources (item_id, group_id, group_name, sender_name, message_id, message_time, snapshot)
                       VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (item_id, message_id) DO NOTHING""",
                    (
                        item_id, src["group_id"], src["group_name"], src["sender_name"], src.get("message_id"),
                        msg_time, src["text"],
                    ),
                )
        # 附件按模型给出的归属挂到事项上；归属不明的也留下来，只是不挂到事项下
        for m in batch:
            for f in m.get("files") or []:
                blob = f.get("blob") or b""
                with conn.cursor() as cur:
                    cur.execute(
                        """INSERT INTO notice_item_files (item_id, message_id, group_id, name, size, summary, content)
                           VALUES (%s,%s,%s,%s,%s,%s,%s)
                           ON CONFLICT (message_id, name) DO NOTHING""",
                        (topic_item.get(belongs.get(f["name"], "")), m.get("message_id"), m["group_id"],
                         f["name"], len(blob), sums.get(f["name"], ""), blob or None),
                    )
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO llm_usage (model, kind, prompt_tokens, output_tokens, messages_in, items_found, cost_yuan)
                   VALUES (%s,%s,%s,%s,%s,%s,%s)""",
                (
                    cfg["model"], usage_kind, pin, pout, len(batch), saved,
                    round(pin / 1e6 * cfg["price_input_per_m"] + pout / 1e6 * cfg["price_output_per_m"], 4),
                ),
            )
        for n in notes:
            text = (n.get("text") or "").strip()
            if not text:
                continue
            idx = n.get("source_index")
            src = batch[idx] if isinstance(idx, int) and 0 <= idx < len(batch) else batch[0]
            with conn.cursor() as cur:
                cur.execute(
                    """INSERT INTO notice_digest_notes (day, group_id, group_name, note, message_id)
                       VALUES (%s,%s,%s,%s,%s)""",
                    (
                        datetime.strptime(src["time"], "%Y-%m-%d %H:%M:%S").date(),
                        src["group_id"], src["group_name"], text, src.get("message_id"),
                    ),
                )
    return saved
