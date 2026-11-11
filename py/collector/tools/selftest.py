"""离线自检：不依赖 QQ，用样例消息验证抽取与去重逻辑。

默认只跑抽取并打印结果，不写库；加 --write 才真正入库（用示例群号，便于事后清理）。
"""

import argparse
import asyncio
import json
import sys

from njupt import db
from collector import extract
from collector.store import recent_candidates, save

GID = 100000001
UID = 100000002
GROUP = "示例通知群"

SAMPLE = [
    {
        "group_id": GID, "group_name": GROUP, "sender_id": UID, "sender_name": "学长",
        "time": "2026-10-10 09:12:00", "files": [], "message_id": 900001, "links": [],
        "text": "【教务处】关于2026-2027学年第一学期网上选用教材的通知：请各位同学于10月20日前登录教务系统完成教材选用，逾期系统关闭。",
    },
    {
        "group_id": GID, "group_name": GROUP, "sender_id": UID, "sender_name": "学长",
        "time": "2026-10-10 09:20:00", "files": [], "message_id": 900002, "links": [],
        "text": "提醒：本周五（10月17日）下午3点在教三-201召开年级大会，请全体同学准时参加。",
    },
    {
        "group_id": GID, "group_name": GROUP, "sender_id": 123456, "sender_name": "同学甲",
        "time": "2026-10-10 09:31:00", "files": [], "message_id": 900003, "links": [],
        "text": "哈哈哈哈今天食堂的饭好难吃啊",
    },
    {
        "group_id": GID, "group_name": GROUP, "sender_id": UID, "sender_name": "学长",
        "time": "2026-10-10 10:05:00", "files": [], "message_id": 900004, "links": [],
        "text": "【学工】国家助学贷款申请材料请于11月10日前交至辅导员办公室，需提交申请表、家庭情况证明、录取通知书复印件。",
    },
]


async def main() -> None:
    parser = argparse.ArgumentParser(description="离线自检抽取与去重")
    parser.add_argument("--write", action="store_true", help="把结果写进数据库（默认只看不写）")
    args = parser.parse_args()

    conn = db.connect()
    try:
        cands = recent_candidates(conn)
        items, notes, files, usage = await extract.extract_items(SAMPLE, cands)
        print("=== 模型返回 ===")
        print(json.dumps({"items": items, "notes": notes, "files": files}, ensure_ascii=False, indent=2))
        print("=== usage ===", usage)
        if not args.write:
            print("（未写库；加 --write 才会入库）")
            return
        saved = await asyncio.to_thread(save, conn, SAMPLE, items, notes, files, usage, cands)
        print(f"=== 新入库 {saved} 项 ===")
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, title, due_at, submit_method, status FROM notice_items WHERE group_id = %s ORDER BY id",
                (GID,),
            )
            for row in cur.fetchall():
                print(" |".join(str(row[k]) for k in ("id", "title", "due_at", "submit_method", "status")))
    finally:
        conn.close()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        sys.exit(130)
