# NJUPT

事项看板与控制台。一个 Next.js 应用同时提供两个站点：看板在 `/`，控制台在 `/console`。

## 结构

- `web/`：Next.js 应用，包含页面、接口、认证与数据访问
- `jobs/`：后台脚本（读报、监测）与任务 worker
- `notifier/`：通知循环（到期提醒、每日摘要、过期处理）
- `docker/`：两个镜像的构建文件（`njupt-web` 只有 Node，`njupt-worker` 是 Python）
- `deploy/`：k8s 清单与发布脚本，见 `deploy/README.md`

采集端在笔记本上运行，是独立仓库（`owner/notice-collector`），不在本仓库内。

## 开发

```bash
cd web
npm install
cp .env.example .env    # 填入数据库地址与 Auth.js 的三个变量
npm run db:generate
npm run dev
```

## 约定

- 数据库是单个 `njupt` 库，表结构以 `web/prisma/schema.prisma` 为准，client 生成到 `web/src/generated/prisma`（不入库）。改表的流程：写 `web/prisma/migrations/<时间戳>_<名字>/migration.sql`（可用 `npx prisma migrate diff --from-url <DSN> --to-schema-datamodel prisma/schema.prisma --script` 生成），然后用 `DATABASE_URL_MIGRATE` 那个连接串执行 `npx prisma migrate deploy`（应用账号没有建表权限）；发布脚本会核对每个迁移是否已应用，没跑完就发版会直接停下。`0_init` 是线上基线
- schema 里声明了 `binaryTargets = ["native", "debian-openssl-3.0.x"]`：在 Windows 上开发、在 Debian 上运行，少了这一行线上会报找不到查询引擎
- 登录只有 Authentik 一条路径（Auth.js，JWT 会话 30 天）；控制台全部页面需要登录，看板的读页面公开、写操作需要登录
- 机器接口 `/api/notify`、`/api/monitor` 用内部令牌，不经过 Auth.js
- 读报的抓取与解析只在 `jobs/app/reading.py` 里实现一份：网页的预览、立即发送都只往 `job_queue` 表里投一条 `target=worker` 的任务，由 `jobs/app/worker.py` 领取执行，页面轮询 `/job/{id}` 取结果
- 看板的群同步、跟进这类任务投给 `target=collector`，由笔记本上的采集端执行
- 数据库角色分三种：`njupt_app` 只有增删改查（应用与后台都用它），`njupt_migrator` 属于属主角色、能改表结构（只在跑迁移时用），`njupt` 供采集端使用。应用账号不再继承属主权限，误操作或注入都删不掉表
