"""采集端入口：起 WS 消费、批处理、心跳，以及任务通道监听。"""

from __future__ import annotations

import asyncio
import signal
import sys
import threading

from njupt import db
from njupt.config import CFG, section

from . import collector, executor, store

# 缺配置节时在这里就停，否则每一批消息都会在抽取阶段失败、最后堆进收件箱
for _name in ("ingest", "collector", "extract"):
    section(_name)


async def main() -> None:
    ids = CFG["collector"]["bootstrap_groups"]
    threading.Thread(target=executor.watch_jobs, args=(asyncio.get_running_loop(),), daemon=True).start()

    while True:
        try:
            init = await asyncio.to_thread(db.connect)
            try:
                store.ensure_groups(init, ids)
                collector.refresh_whitelist(init)
                print(f"[init] 白名单 {len(collector.WL)} 个群：{sorted(collector.WL)}", flush=True)
            finally:
                init.close()
            running = [asyncio.create_task(c) for c in (collector.consume(), collector.flusher(), collector.beats())]
            done, _ = await asyncio.wait(running, return_when=asyncio.FIRST_COMPLETED)
            for t in running:
                t.cancel()
            await asyncio.gather(*running, return_exceptions=True)
            err = next((t.exception() for t in done if not t.cancelled() and t.exception()), None)
            if err is not None:
                print(f"[loop] 任务异常退出：{type(err).__name__}: {err}", flush=True)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"[loop] 启动失败，5 秒后重试：{type(e).__name__}: {e}", flush=True)
        await asyncio.sleep(5)


if __name__ == "__main__":
    signal.signal(signal.SIGINT, lambda *_: sys.exit(0))
    asyncio.run(main())
