"""采集链路自检。

用法：
  uv run python -m tools.pipetest full    抽取 + 入库 + 缺口，跑完自动清理
  uv run python -m tools.pipetest first   跨进程缺口自检第一步
  uv run python -m tools.pipetest second  跨进程缺口自检第二步（必须是新进程）
"""

import asyncio
import os
import sys

from njupt import db
from collector import collector

# 自检用的假数据；要拿真实群自检，就把这几个值写进 .env
GID = int(os.environ.get("PILOT_GID", "100000001"))
UID = int(os.environ.get("PILOT_UID", "100000002"))
BOT = int(os.environ.get("PILOT_BOT", "100000003"))
GROUP = os.environ.get("PILOT_GROUP", "示例通知群")


def ev(real_seq, mid, text, uid=UID, name="学长", ts=1760000000):
    """按真实 OneBot 事件的形状构造：message_seq 等于 message_id，逐条递增的是 real_seq。"""
    return {
        "post_type": "message", "message_type": "group", "sub_type": "normal",
        "message_id": mid, "message_seq": mid, "real_seq": real_seq,
        "group_id": GID, "group_name": GROUP, "user_id": uid,
        "time": ts, "self_id": BOT, "message_format": "array",
        "sender": {"user_id": uid, "nickname": name, "card": name, "role": "admin"},
        "message": [{"type": "text", "data": {"text": text}}],
        "raw_message": text,
    }


def clean(conn) -> None:
    with conn.cursor() as cur:
        cur.execute(
            "TRUNCATE notice_items, notice_item_sources, notice_digest_notes, llm_usage, notice_pushes"
            " RESTART IDENTITY CASCADE"
        )
        cur.execute("DELETE FROM collector_gaps")
        cur.execute("UPDATE notice_groups SET last_seq = NULL, name = '' WHERE id = %s", (GID,))


async def main() -> None:
    phase = sys.argv[1] if len(sys.argv) > 1 else "full"
    conn = db.connect()
    if phase == "clean":
        clean(conn)
        print("已清理")
        return

    collector.refresh_whitelist(conn)
    print("白名单:", collector.WL, "内存中的序号基准:", collector.LAST_SEQ)

    if phase == "first":
        collector.on_message(conn, ev(7000, 111111, "第一条"))
        collector.on_message(conn, ev(7001, 222222, "第二条"))
        with conn.cursor() as cur:
            cur.execute("SELECT last_seq FROM notice_groups WHERE id = %s", (GID,))
            print("写入两条后，库里的 last_seq =", cur.fetchone()["last_seq"], "（应为 7001）")

    elif phase == "second":
        collector.on_message(conn, ev(7010, 333333, "重启后收到的第一条"))
        with conn.cursor() as cur:
            cur.execute("SELECT from_seq, to_seq, missing FROM collector_gaps ORDER BY id DESC LIMIT 1")
            g = cur.fetchone()
        print("新进程里的缺口记录:", g)
        assert g and g["missing"] == 8, "跨进程缺口检测失败"
        print("断言通过：采集端重启后仍能发现中断期间的缺号 7001→7010")
        clean(conn)
        print("已清理")

    else:
        clean(conn)
        print("\n=== 灌入 3 条事件（前两条连续，第三条跳号）===")
        collector.on_message(conn, ev(6274, 789158732, "【教务处】请于10月20日前登录教务系统完成本学期教材选用，逾期系统关闭。"))
        collector.on_message(conn, ev(6275, 1217052811, "哈哈哈哈今天食堂的饭真难吃"))
        collector.on_message(conn, ev(6280, 892112429, "提醒：本周五（10月17日）下午3点在教三-201召开年级大会，请全体同学准时参加。"))
        print("缓冲条数:", len(collector.BUF))
        with conn.cursor() as cur:
            cur.execute("SELECT from_seq, to_seq, missing FROM collector_gaps ORDER BY id DESC LIMIT 1")
            g = cur.fetchone()
        print("缺口记录:", g)
        assert g and g["missing"] == 4, "缺口检测不符合预期"
        print("断言通过：连续消息不误报，跳号记为 6275→6280 缺 4 条")

        print("\n=== 触发抽取与入库 ===")
        await collector.flush(conn)
        with conn.cursor() as cur:
            cur.execute("SELECT id, title, due_at, group_name, sender_name FROM notice_items ORDER BY id")
            for r in cur.fetchall():
                print(" 事项:", r["id"], r["title"], "|", r["due_at"], "|", r["group_name"], r["sender_name"])
            cur.execute("SELECT count(*) AS n FROM notice_item_sources")
            print("来源记录:", cur.fetchone()["n"])
            cur.execute("SELECT prompt_tokens, output_tokens, cost_yuan FROM llm_usage ORDER BY id DESC LIMIT 1")
            print("用量:", cur.fetchone())
        clean(conn)
        print("\n已清理自检数据")


if __name__ == "__main__":
    asyncio.run(main())
