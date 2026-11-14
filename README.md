# NJUPT

事项看板与控制台。一个 Next.js 应用同时提供两个站点：看板在 `/`，控制台在 `/console`。

## 业务域

- 事项：从白名单群消息里抽出待办、合并重复、展示、推送提醒
- 读报：每天选一篇 China Daily 报道发邮件；随邮件附一段 AI 摘要，英文（50–100 词）与中文各一份，每份含一句话介绍、关键细节与一段评论。摘要按文章缓存，第二次发送不再调用模型
- 通知：QQ 与邮件两条通道，被事项和读报共用
- 平台：任务队列、探活、配置与事件

## 结构

- `web/`：Next.js 应用，包含页面、接口、认证与数据访问
- `py/njupt/`：Python 共享库，配置加载、数据库连接、通知转发、任务队列
- `py/collector/`：采集端。连 OneBot 协议端收群消息，抽成事项后入库，同时执行看板下发的采集任务
- `py/worker/`：任务队列消费者，执行读报的预览与发送
- `py/jobs/`：定时作业。`python3 -m jobs` 按 `schedules` 表把到点的作业跑一轮：读报、到期提醒、日报、过期清理、链路自检、探活
- `docker/`：两个镜像的构建文件（`njupt-web` 只有 Node，`njupt-worker` 是 Python）
- `deploy/`：k8s 清单与发布脚本，见 `deploy/README.md`

采集端跑在笔记本上（需要它那台机器上的 QQ 协议端），其余组件跑在 k3s 里。它的运行环境——虚拟环境、`config.toml`、`.env`、日志、启动脚本——留在独立目录 `notice/`，代码在 `py/collector/`；两者分开是因为运行环境里有这台机器的私有值，不进任何仓库。

## 开发

```bash
cd web
npm install
cp .env.example .env    # 填入数据库地址与 Auth.js 的三个变量
npm run db:generate
npm run dev
```

Python 侧：

```bash
cd py
uv sync
export NJUPT_CONFIG_DIR=../notice   # 指向含 config.toml 的目录
python -m collector          # 采集端
python -m worker             # 任务消费者
python -m jobs --once        # 定时作业跑一轮（到点才动手）
python -m jobs --job reading # 只跑指定作业，不看 cron
python -m jobs --list        # 打印调度表与上次结果
python -m jobs.reading --once # 读报一轮（绕开调度表）
python -m jobs.watchdog --once  # 探活一轮
```

## 约定

- 数据库是单个 `njupt` 库，表结构以 `web/prisma/schema.prisma` 为准，client 生成到 `web/src/generated/prisma`（不入库）。改表的流程：写 `web/prisma/migrations/<时间戳>_<名字>/migration.sql`（可用 `npx prisma migrate diff --from-url <DSN> --to-schema-datamodel prisma/schema.prisma --script` 生成），然后用 `DATABASE_URL_MIGRATE` 那个连接串执行 `npx prisma migrate deploy`（应用账号没有建表权限）；发布脚本会核对每个迁移是否已应用，没跑完就发版会直接停下。`0_init` 是线上基线
- 表名不带域前缀，名字自己说明装的是什么：事项是 `items`/`item_sources`/`item_files`，投递账本是 `deliveries`，读报是 `articles`/`sends`，探活是 `probe_status`，任务队列是 `task_queue`
- schema 里声明了 `binaryTargets = ["native", "debian-openssl-3.0.x"]`：在 Windows 上开发、在 Debian 上运行，少了这一行线上会报找不到查询引擎
- 登录只有 Authentik 一条路径（Auth.js，JWT 会话 30 天）；控制台全部页面需要登录，看板的读页面公开、写操作需要登录
- 机器接口 `/api/notify` 用内部令牌，不经过 Auth.js。探活结果由集群里的定时任务直接写表，不走上报接口
- 通知只有一处实现（`web/src/lib/channels/`），Python 侧统一走 `njupt.notify` 转发到 `/api/notify`，不在各模块里各写一份
- 通道是一张列表：每项一个类型（邮件、QQ 官方机器人、QQ OneBot）、自己的凭据与收件人，可单独启用或设为兜底，发送时同族里「总是发」的全部发，一条都没发成才轮到兜底项。加通道就是加一条记录。QQ 官方机器人默认发 Markdown 加跳转按钮，平台拒收富文本时自动退回纯文本；回调地址 `/api/qqbot` 需在开放平台订阅全部事件。凭据在控制台「通知通道」维护
- 读报的抓取与解析只在 `py/jobs/reading.py` 里实现一份：网页的预览、立即发送都只往 `task_queue` 表里投一条 `target=worker` 的任务，由 `py/worker` 领取执行，页面轮询 `/job/{id}` 取结果
- 看板的群同步、跟进这类任务投给 `target=collector`，由采集端执行
- 数据库角色分三种：`njupt_app` 只有增删改查（应用与后台都用它），`njupt_migrator` 属于属主角色、能改表结构（只在跑迁移时用），`njupt` 供采集端使用。应用账号不继承属主权限，误操作或注入都删不掉表
