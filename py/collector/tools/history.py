"""重新分析白名单群最近若干天的历史消息。

用法：python -m collector.tools.history [天数，默认 3]
"""

import sys

from njupt import tasks

days = int(sys.argv[1]) if len(sys.argv) > 1 else 3
jid = tasks.submit("history", str(days))
row = tasks.wait(jid, timeout=300)
print(row["result"] if row else "任务没了")
