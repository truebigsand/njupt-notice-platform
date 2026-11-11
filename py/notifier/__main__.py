"""通知调度入口：每 120 秒走一遍 scheduler。"""

from __future__ import annotations

import asyncio

from njupt import db

from . import tasks


async def main() -> None:
    while True:
        conn = None
        try:
            conn = db.connect()          # 每轮新建：数据库重启或连接被断，下一轮自然恢复
            await tasks.scheduler(conn)
        except Exception as e:
            print(f"[notify] {type(e).__name__}: {e}", flush=True)
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
        await asyncio.sleep(120)


if __name__ == "__main__":
    asyncio.run(main())
