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

# Ctrl-C 只置这个标记，由主循环把缓冲处理完再退出。原来的 handler 直接 sys.exit，
# 缓冲里最多 5 分钟的消息（flush_interval_sec）会随进程一起消失。
STOP = asyncio.Event()


def _on_signal(*_) -> None:
    print("[main] 收到中断，处理完当前缓冲再退出", flush=True)
    STOP.set()


async def drain() -> None:
    """退出前把缓冲里剩下的消息抽出来落库。"""
    if not collector.BUF:
        return
    conn = None
    try:
        conn = await asyncio.to_thread(db.connect)
        await collector.flush(conn)
    except Exception as e:
        print(f"[main] 退出前处理缓冲失败（{len(collector.BUF)} 条仍在内存里）：{type(e).__name__}: {e}", flush=True)
    finally:
        if conn is not None:
            conn.close()


async def main() -> None:
    ids = CFG["collector"]["bootstrap_groups"]
    threading.Thread(target=executor.watch_jobs, args=(asyncio.get_running_loop(),), daemon=True).start()

    while not STOP.is_set():
        try:
            init = await asyncio.to_thread(db.connect)
            try:
                store.ensure_groups(init, ids)
                collector.refresh_whitelist(init)
                print(f"[init] 白名单 {len(collector.WL)} 个群：{sorted(collector.WL)}", flush=True)
                back = collector.restore(init)
                if back:
                    print(f"[init] 恢复 {back} 条上次没处理完的消息", flush=True)
            finally:
                init.close()
            running = [asyncio.create_task(c) for c in (collector.consume(), collector.flusher(), collector.beats())]
            stopper = asyncio.create_task(STOP.wait())
            done, _ = await asyncio.wait(running + [stopper], return_when=asyncio.FIRST_COMPLETED)
            for t in running:
                t.cancel()
            await asyncio.gather(*running, return_exceptions=True)
            stopper.cancel()
            err = next((t.exception() for t in done if not t.cancelled() and t.exception()), None)
            if err is not None:
                print(f"[loop] 任务异常退出：{type(err).__name__}: {err}", flush=True)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"[loop] 启动失败，5 秒后重试：{type(e).__name__}: {e}", flush=True)
        if STOP.is_set():
            break
        await asyncio.sleep(5)

    await drain()


if __name__ == "__main__":
    signal.signal(signal.SIGINT, _on_signal)
    signal.signal(signal.SIGTERM, _on_signal)
    asyncio.run(main())
    sys.exit(0)
