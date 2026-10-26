# 部署

## 目录约定

| 路径 | 内容 |
|---|---|
| `/opt/njupt-web` | Next standalone 产物（`server.js`、`.next/`、`public/`、`node_modules/` 里被裁过的部分） |
| `/opt/njupt-jobs` | `jobs/` 的拷贝 + `.venv` |
| `/opt/njupt/config/web.env` | 站点环境变量：两个数据库地址、Auth.js 三件套、`AUTH_URL`、`INTERNAL_TOKEN`、`PGHOST` 等 |
| `/opt/njupt/config/console.env` | 现有控制台配置，jobs 复用（读报/监测读它的 PG 与 channels 段） |
| `/opt/njupt/config/console/` | `config.toml` 与 `config.local.toml`（`NJUPT_CONFIG_DIR` 指向这里） |

## 构建与上传

```bash
cd web
pnpm install
pnpm build                      # 产物在 .next/standalone 与 .next/static
rsync -a --delete .next/standalone/ infra:/opt/njupt-web/
rsync -a .next/static/            infra:/opt/njupt-web/.next/static/
rsync -a public/                  infra:/opt/njupt-web/public/
rsync -a ../jobs/                 infra:/opt/njupt-jobs/ --exclude .venv --exclude __pycache__
```

`server.js` 里 `HOSTNAME`/`PORT` 由 unit 提供。

## 首次准备

```bash
infra$ uv venv /opt/njupt-jobs/.venv
infra$ /opt/njupt-jobs/.venv/bin/python -m pip install -e /opt/njupt-jobs    # 或 uv pip install -r
infra$ install -m 644 ops/njupt-web.service /etc/systemd/system/
infra$ install -m 644 ops/njupt-jobs-*.service ops/njupt-jobs-*.timer /etc/systemd/system/
infra$ systemctl daemon-reload
infra$ systemctl enable --now njupt-web njupt-jobs-reading.timer njupt-jobs-monitor.timer
```

`web.env` 至少包含：

```
AUTH_SECRET=...
AUTH_URL=https://notice.example.com
AUTH_AUTHENTIK_ID=...
AUTH_AUTHENTIK_SECRET=...
AUTH_AUTHENTIK_ISSUER=https://auth.example.com/application/o/njupt-app/
CONSOLE_DATABASE_URL=postgresql://njupt_console_app:...@127.0.0.1:5434/njupt_console
NOTICE_DATABASE_URL=postgresql://njupt_notice_app:...@127.0.0.1:5434/njupt_notice
INTERNAL_TOKEN=...
NJUPT_CONFIG_DIR=/opt/njupt/config/console
PGHOST=127.0.0.1
PGPORT=5434
PGDATABASE=njupt_console
PGUSER=njupt_console_app
PGPASSWORD=...
```

## 切换

1. 起 `njupt-web`，用 tailnet 直连 `http://192.0.2.20:8100` 验收
2. 1Panel 里把 `notice.example.com` 站点的上游从 `192.0.2.20:8098` 改到 `192.0.2.20:8100`
3. `console.example.com` 由站点整站反代改为 301 到 `https://notice.example.com/console`
4. 停掉旧服务：`systemctl disable --now njupt-console njupt-notice-dashboard`（`njupt-notice-notifier` 继续跑）
5. 旧 unit 与 venv 当天保留，回滚就是把上游改回 8098 并 `systemctl start` 旧服务

## 机器接口

`/api/notify` 与 `/api/monitor` 用 `X-Internal-Token`，不经过登录：

- 笔记本采集端：`.env` 里 `CONSOLE_URL` 改成 `https://notice.example.com`
- core 探活：`watchdog.json` 里 `控制台`、`控制台公网` 两个目标的 URL 改成新地址

## 已知阻塞（2026-10-26 实测）

两台事需要先定，否则 `njupt-web` 起不来：

1. **standalone 产物在 pnpm 下不完整**：`node_modules` 是指向 `.pnpm` 的符号链接，且互相成环，打包后 `@swc/helpers` 等包缺失，服务以 `MODULE_NOT_FOUND` 退出。三条出路：
   - 在 infra 装 pnpm（或 `corepack enable`），用仓库里的 `pnpm-lock.yaml` 在服务器上 `pnpm install --prod`，再 `next start`
   - 本地用 npm 装一遍依赖、重新构建，上传扁平 `node_modules`（约 150–250 MB）
   - 或者改用 `npm ci` 复现（需要提交 `package-lock.json`）
2. **jobs 的 venv 建不出来**：infra 的 `python3 -m venv` 报 `ensurepip is not available`（缺 `python3.14-venv` 包）。当前先把 `JOBS_PYTHON` 指向现成的 `/opt/njupt-console/.venv/bin/python`，它的 httpx / psycopg / websockets 都在；代价是旧控制台目录不能删。
