# 结构与命名

记录几条容易反复讨论的决定，改之前先看这里。

## 为什么 Python 都在 `py/`

原来分成 `jobs/`、`notifier/`、`notice/` 三个包，每个都有一份 `config.py` 和 `db.py`，改一处配置要同步三遍。收拢到 `py/` 之后，共享能力只有 `py/njupt/` 一处：

- `config.py`：环境变量 → `config.toml` → `config.local.toml` → 数据库 `settings` 表
- `db.py`：连接、心跳、事件
- `notify.py`：转发到 `/api/notify`，带冷却的告警
- `tasks.py`：`task_queue` 的提交、领取、写回

`web/` 保持独立，Next.js 的 `app/` 路由约定优先，强行套业务域目录会破坏框架语义。

## 进程入口与命名

一个包就是一个部署单元，包名同时是心跳组件名：

| 包 | 入口 | 部署单元 | 心跳组件 | 等什么 |
|---|---|---|---|---|
| `py/collector/` | `python3 -m collector` | 笔记本上的进程 | `collector` | QQ 消息 |
| `py/worker/` | `python3 -m worker` | Deployment `njupt-worker` | `worker` | `task_queue` 里的活 |
| `py/jobs/` | `python3 -m jobs --once` | CronJob `njupt-jobs`（`*/2`） | `jobs` | `schedules` 表到点 |

`jobs` 与 `worker` 的差别就是最后一列：worker 等队列（人点按钮下发），jobs 等时间（表到点）。两边都在执行 Python 任务，但触发源与生命周期不同——worker 常驻轮询，jobs 每次起一个 Pod 跑完退出。

两个名字不再使用：`notifier`（原常驻推送循环，已解散进 `jobs` 的作业）、`runner`（原 `jobs/runner.py`；runner 在 CI 语境里指常驻等活的进程，与本项目相反）。

## 文件按什么拆

判断依据只有一条：文件里是不是有两条互不相关的触发路径，或两套互不依赖的逻辑。不看行数。

- `collector/collector.py` 从 930 行拆成三份：`store.py` 管去重匹配与事务落库，`executor.py` 管响应看板下发的任务，`collector.py` 只管 WS 收消息到交给落库。拆 `store.py` 是为了让依赖单向——两个调它，它谁也不调回去
- `jobs/reading.py` 拆出 `reading_parse.py`（正文抽取，纯函数）与 `reading_notice.py`（把文章切成内容块，版式由控制台渲染）；留下的是抓取编排与发送
- `store.save()` 单个函数 181 行没有拆：去重、相似度匹配、合并来源、更新状态、写附件必须一次原子完成，拆开只能靠传五六个中间结果

## 表名为什么没有前缀

前一轮是 `notice_items`、`reading_sends`、`monitor_status` 这种带域前缀的写法，前缀用来分组。现在表名自己说明装的是什么，Group 由文档承担：

| 业务 | 表 |
|---|---|
| 事项 | `items` `item_sources` `item_files` `digest_notes` |
| 投递 | `deliveries` |
| 群与采集 | `groups` `inbox` `gaps` `heartbeats` |
| 读报 | `articles` `sends` |
| 探活 | `probe_status` |
| 平台 | `task_queue` `settings` `events` `llm_usage` `schedules` |

两处刻意保留区分：探活结果叫 `probe_status` 而不是 `monitor_status`，避免和页面上的「监测」混淆；任务队列叫 `task_queue` 而不是 `job_queue`，避免和 k8s 的 Job 混淆。

Prisma 的 model 名和表名一致，所以 schema 里只在名字不同时才写 `@@map`。

## 页面路径

`/console/pushes` 展示的是推送记录。它原来叫 `/console/notice`，但 `notice` 在别处指事项采集，同一屏里两个含义容易看错。导航文案仍是「通知看板」。

## 探活为什么在集群里

探活原来跑在单台节点的 systemd timer 上，脚本和配置都在仓库外。迁进 k3s 之后和其余定时任务同一套发布流程，改代码就是改仓库。

探活只判断「进程还在、端口能连、页面能开」，不承担业务健康检查。具体每个目标的期望值写在 `config.toml` 的 `[[watchdog.targets]]` 中，由 `py/jobs/watchdog.py` 读取执行。

## 什么时候跑：只有 schedules 表一处

`notifier` 那个常驻循环、`reading`/`monitor`/`watchdog` 三个 CronJob 曾经是四种调度实现（60 s / 120 s / 300 s / 120 s，各自在函数体里判时间）。现在只有一处：

- `schedules` 表一行一个作业：cron、单作业超时、上次结果。
- `py/jobs/__main__.py`（`python3 -m jobs`）由**唯一一个** CronJob 每 2 分钟拉起一次，查表拿到点的作业，并发跑，各自用 `pg_try_advisory_lock` 防重入。
- 作业本体是无状态函数 `async def name(conn) -> dict`，接一条连接、返回结果，不管自己什么时候被调用。

两条规矩：

1. **cron 的粒度必须落在 2 分钟栅格上**（偶数分钟）。写 `*/5` 会永远碰不上。
2. 「这一轮该不该发」的业务窗口留在作业里（21:00 之后才发日报、55 分钟内不重复合并、10 分钟重试）。调度回答「什么时候轮到」，作业回答「这一轮要不要发」，两者不是一回事。

加一个定时作业 = 插一行 `schedules` + 写一个函数 + 在 `jobs/__main__.py` 的 `JOBS` 里登记。不需要改 k8s 清单。

## 通知内容：Python 只说「发什么」，TS 决定「长什么样」

跨进程负载是语义的：

```
{kind, push_kind, item_ids: [12, 34], title, notes, gaps, url}
```

标题、截止时间、群名由 `web/src/lib/channels/expand.ts` 按 id 补齐，渲染只有 `channels/notice.ts` 一处。读报这类长文用 `sections`（lead / para / quote / image 块）传内容，HTML 由同一个渲染器拼。

读报不再在 Python 里拼卡片，邮件版式只有 `channels/notice.ts` 一份。`kind: "raw"` 仍保留，但只给纯文本告警用（`html` 恒为空）：读报与事项提醒都不再走它，改样式只改一个语言。

## 投递账本只有一张表

`deliveries` 一行 = 某个通道条目发了一次：`channel_id` 追到具体哪条通道，`item_id` 追到具体事项，`kind` 是 `due24` / `new` / `digest` / `test` / `reading`。

- 写点唯一：`web/src/lib/channels/index.ts` 的 `record()`。Python 不再写推送账本。
- `pushes` 与 `channel_tests` 已并入此表：前者只有 Python 写、后者只有 TS 写，两个页面各查各的。
- 批次推送（小时合并、日报）按事项逐条落行，所以「这条事项发过没有」仍是一次索引查询。

## 事项可见性写在视图里

「停用群的事项不显示」原来在 web 侧 6 处查询里各写一遍，Python 的 `expire` 漏了这条。现在是一个视图：

```sql
items_visible  -- NOT EXISTS (停用群)
```

读列表、计数、日历、清理一律 `FROM items_visible`。Python 侧用到的地方同样走视图。

## web 的读模型层

页面不写 SQL，查询在 `web/src/lib/queries/`：

- `items.ts`：看板列表与计数、日历、详情、过期清理
- `groups.ts`：白名单
- `console.ts`：三张控制台页共用的统计、心跳、账本

动态 WHERE 仍用字符串 + 参数数组拼（`$queryRawUnsafe`）。`Prisma.sql` 片段在 Next 打包分块后会退化成 jsonb 绑定参数（`WHERE $1` / `ORDER BY $2`），这条路径不依赖它。

## 心跳按组件名上报

进程调 `db.beat(conn, "collector")`，名字到显示名的映射在 `py/njupt/db.py` 的 `COMPONENTS`，判活阈值在 `heartbeats.stale_after_sec`。页面与 `watchdog` 读同一行的阈值，不再各写一个常数（曾经概览页判 720 秒、通知看板判 360 秒，同一个组件在两个页面结论相反）。

## 迁移在哪跑

`deploy/deploy.sh` 在同步完源码后、构建镜像前，用 migrator 身份在本机跑 `prisma migrate deploy`（DSN 从构建节点的 `/opt/njupt/config/njupt.env` 取）。构建节点上没有 prisma CLI，web 镜像是 standalone，容器里也没有——所以这一步只能在发布脚本里。

`apply.sh --check` 仍会复核 `_prisma_migrations`，缺一条就停。

**新建的表要显式授权**：表由 `njupt_migrator` 建、归 `njupt_app_owner`，应用角色 `njupt_app` 需要 `SELECT/INSERT/UPDATE/DELETE`。`20261114060000_schedules_grants` 已经把 migrator 的默认权限定死，新建表不会再漏；但如果以后换角色建表，记得改这条。

