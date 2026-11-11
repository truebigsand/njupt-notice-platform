"""去重自检：同一条通知用两种说法分两批送入，看是否合并为一条并保留两个来源。"""

import asyncio
import sys

from njupt import db
from collector import collector
from .pipetest import BOT, GID, GROUP, UID, clean, ev


def batch(text, seq, mid, name="学长"):
    return [{
        "group_id": GID, "group_name": GROUP, "sender_id": UID,
        "sender_name": name, "time": "2026-10-10 09:00:00", "files": [], "message_id": mid,
        "text": text,
    }]


async def main() -> None:
    conn = db.connect()
    collector.refresh_whitelist(conn)
    clean(conn)

    print("=== 第一批 ===")
    await collector.flush_batch(conn, batch("【教务处】关于本学期教材选用的通知：请各位同学于10月20日前登录教务系统完成教材选用，逾期系统关闭。", 8001, 5001))
    print("=== 第二批（同一件事，换了个说法）===")
    await collector.flush_batch(conn, batch("转发一下：教材选用记得在10月20号之前上教务系统选，过期就关了。", 8002, 5002, name="同学乙"))

    with conn.cursor() as cur:
        cur.execute("SELECT id, title, due_at, group_name FROM notice_items ORDER BY id")
        items = cur.fetchall()
        for r in items:
            print(" 事项:", r["id"], "|", r["title"], "|", r["due_at"])
        cur.execute("SELECT item_id, sender_name, left(snapshot, 24) AS snap FROM notice_item_sources ORDER BY id")
        for r in cur.fetchall():
            print(" 来源: item", r["item_id"], "|", r["sender_name"], "|", r["snap"], "...")
    print(f"\n结论：{len(items)} 条事项，{sum(1 for _ in [0]) and ''}", "合并成功" if len(items) == 1 else "未合并（两条独立事项）")


if __name__ == "__main__":
    asyncio.run(main())
