"""LLBot 上线自检：确认 OneBot 可用、QQ 已登录、试点群在可见列表里、采集端已连上。

用法：uv run python -m tools.check_llbot
"""

import asyncio
import json
import os

import websockets

from njupt import db
from njupt.config import CFG

URL = CFG["ingest"]["ob_ws_url"]
TOKEN = os.environ.get("OB_TOKEN", "")
PILOT = int(os.environ.get("PILOT_GID", "100000001"))


async def main() -> None:
    headers = {"Authorization": f"Bearer {TOKEN}"} if TOKEN else {}
    print(f"连接 {URL}")
    async with websockets.connect(URL, additional_headers=headers, open_timeout=15) as ws:

        async def call(action: str, params: dict | None = None, echo: str = "x"):
            await ws.send(json.dumps({"action": action, "params": params or {}, "echo": echo}))
            while True:
                ev = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
                if ev.get("echo") == echo:
                    return ev

        info = await call("get_login_info", echo="info")
        print("登录账号:", info.get("data"))

        ver = await call("get_version_info", echo="ver")
        print("实现版本:", ver.get("data"))

        groups = await call("get_group_list", echo="groups")
        gs = groups.get("data") or []
        print(f"可见群 {len(gs)} 个：")
        for g in gs:
            mark = "  ← 试点群" if g.get("group_id") == PILOT else ""
            print(f"  {g.get('group_id')}  {g.get('group_name')}  ({g.get('member_count')} 人){mark}")
        if not any(g.get("group_id") == PILOT for g in gs):
            print(f"⚠ 试点群 {PILOT} 不在可见列表里——机器人不在该群内，采不到消息")

    conn = db.connect()
    with conn.cursor() as cur:
        cur.execute("SELECT id, source, last_seen_at, connected, disconnected_since FROM collector_heartbeats ORDER BY id")
        for r in cur.fetchall():
            print(f"心跳 #{r['id']} {r['source']}: 最近 {r['last_seen_at']:%H:%M:%S} 连接={r['connected']} 断开起于={r['disconnected_since']}")
        cur.execute("SELECT id, enabled, last_seq FROM notice_groups")
        for r in cur.fetchall():
            print(f"白名单 {r['id']} 启用={r['enabled']} 最后序号={r['last_seq']}")


if __name__ == "__main__":
    asyncio.run(main())
