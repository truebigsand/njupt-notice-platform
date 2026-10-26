# NJUPT

事项看板与控制台。一个 Next.js 应用同时提供两个站点：看板在 `/`，控制台在 `/console`。

## 目录

- `web/`：Next.js 应用，包含页面、接口、认证与数据访问
- `jobs/`：后台脚本（读报、监测），由 systemd timer 触发
- `collector/`：本机采集端，把 QQ 群消息写入数据库
- `ops/`：部署脚本与旧站 unit 存档（`ops/legacy/`）

迁移期旧站点代码仍在 `notice/`、`console/`、`login/` 三个目录，不纳入本仓库。

## 开发

```bash
cd web
npm install
cp .env.example .env    # 填入两个数据库地址与 Auth.js 的三个变量
npm run db:generate
npm run dev
```

## 约定

- 数据库表结构以 `web/prisma/console/schema.prisma` 与 `web/prisma/notice/schema.prisma` 为准；改表用 `npx prisma migrate dev --schema <该文件>`，不手改线上库。两边都有一份 `0_init` 基线，线上已 `migrate resolve --applied` 过，后续迁移只会产生增量
- 两个 schema 都声明了 `binaryTargets = ["native", "debian-openssl-3.0.x"]`：在 Windows 上开发、在 Debian 上运行，少了这一行线上会报找不到查询引擎
- 两个库各自一个 Prisma client，生成到 `web/src/generated/{console,notice}`，不入库
- 登录只有 Authentik 一条路径（Auth.js，JWT 会话 30 天）；控制台全部页面需要登录，看板的读页面公开、写操作需要登录
- 机器接口 `/api/notify`、`/api/monitor` 用内部令牌，不经过 Auth.js
- 读报的抓取与解析只在 `jobs/app/reading.py` 里实现一份：网页上的预览、立即发送按 `JOBS_PYTHON` 调这个模块，与定时器共用同一套逻辑
