"""对现成的 OneBot 实现取几条真实历史消息，只核对事件结构与解析结果，不输出消息正文。

用法：PROBE_URL / PROBE_TOKEN 指向任意 OneBot 11 服务（只调用只读接口）。
"""

import asyncio
import collections
import json
import os

import websockets

from collector.collector import text_of

URL = os.environ.get("PROBE_URL", "ws://127.0.0.1:3001")
TOKEN = os.environ.get("PROBE_TOKEN", "")


async def main() -> None:
    headers = {"Authorization": f"Bearer {TOKEN}"} if TOKEN else {}
    async with websockets.connect(URL, additional_headers=headers, open_timeout=10) as ws:

        async def call(action: str, params: dict, echo: str):
            await ws.send(json.dumps({"action": action, "params": params, "echo": echo}))
            while True:
                ev = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
                if ev.get("echo") == echo:
                    return ev

        info = await call("get_login_info", {}, "i1")
        print("get_login_info:", {k: type(v).__name__ for k, v in (info.get("data") or {}).items()})

        groups = await call("get_group_list", {}, "g1")
        gs = groups.get("data") or []
        print(f"可见群数 {len(gs)}，群对象字段: {sorted(gs[0].keys()) if gs else '无'}")
        if not gs:
            return

        gid = gs[0]["group_id"]
        hist = await call("get_group_msg_history", {"group_id": gid, "count": 5}, "h1")
        msgs = (hist.get("data") or {}).get("messages") or []
        print(f"历史消息 {len(msgs)} 条")

        segs = collections.Counter()
        for m in msgs:
            for s in m.get("message") or []:
                segs[s.get("type")] += 1
            parsed = text_of(m.get("message"))
            print(
                "  message_id=%s seq=%s real_seq=%s sender字段=%s 段落=%d 解析文本长度=%d 非空=%s"
                % (
                    m.get("message_id"),
                    m.get("message_seq"),
                    m.get("real_seq"),
                    sorted((m.get("sender") or {}).keys()),
                    len(m.get("message") or []),
                    len(parsed),
                    bool(parsed),
                )
            )
        print("消息段类型统计:", dict(segs))
        print("顶层事件字段样例:", sorted(msgs[0].keys()) if msgs else "无")


if __name__ == "__main__":
    asyncio.run(main())
