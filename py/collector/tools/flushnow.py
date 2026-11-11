"""让采集端立刻处理已缓存的群消息。

用法：python -m collector.tools.flushnow
"""

from njupt import tasks

jid = tasks.submit("flush")
row = tasks.wait(jid, timeout=60)
print(row["result"] if row else "任务没了")
