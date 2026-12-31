# 部署

站点跑在 k3s 的 `njupt` 命名空间；web 两个副本分别落在两台业务节点（记为 `node-a` / `node-b`）。数据库是宿主机上的 PostgreSQL 主库（`node-b:5432`）与异步副库（`node-a:5432`），不在集群内。

## 结构

| 路径 | 内容 |
|---|---|
| `docker/web.Dockerfile` | 站点镜像：Node + Next standalone |
| `docker/worker.Dockerfile` | 后台镜像：Python（采集端、任务 worker、定时作业） |
| `deploy/k8s/` | 命名空间、web、worker、定时作业（`njupt-jobs`，跑 `schedules` 表里到点的作业） |
| `deploy/configmaps.sh` | 把 `/opt/njupt/config/config.toml` 同步成 ConfigMap |
| `deploy/build.sh` | 在 `node-b` 构建两个镜像并导入 k3s 的 containerd |
| `deploy/apply.sh` | 在 `node-b` 替换镜像标签并下发清单 |
| `deploy/deploy.sh` | 本机一条龙：同步源码 → 构建 → 推到两台 → 下发（节点 SSH 地址通过环境变量或 `deploy/.env.local` 提供） |

## 首次准备

在 `node-b` 上：

```bash
mkdir -p /opt/njupt/config
# 放入合并后的 config.toml（channels/reading/collector/ingest/extract/notify/retention/watchdog）

bash deploy/configmaps.sh

kubectl -n njupt create secret generic njupt-env --from-env-file=/opt/njupt/config/njupt.env --dry-run=client -o yaml | kubectl apply -f -
```

`kubectl` 用两台节点上的 `/usr/local/bin/kubectl`（k3s 的软链），kubeconfig 由 `deploy/kubeconfig.sh` 选，默认 `/etc/rancher/k3s/k3s.yaml`。

## 发布

先在未跟踪文件 `deploy/.env.local`（或当前 shell 环境变量）里设置两台节点的 SSH 地址：

```bash
NODE_A=root@<standby-ip>
NODE_B=root@<primary-ip>
```

再执行发布：

```bash
deploy/deploy.sh            # 完整发布
deploy/deploy.sh --check    # 只检查迁移与清单，不构建不下发
```

`--check` 先核对每个迁移是否都已在库里应用、Secret 与 ConfigMap 是否存在、清单能否通过服务端 dry-run，几秒钟出结果。迁移未应用时发版，运行期会返回 500，所以这项检查排在构建之前。

完整发布的顺序：同步源码到 `node-b` → 本机跑数据库迁移 → 清单 dry-run → 按需构建 `njupt-web`/`njupt-worker` → 分发到两台 containerd → 下发清单并等就绪。

只有 `web/`、`py/`、`docker/` 或 `.dockerignore` 变了才会重建镜像。只改清单或文档时沿用集群里已有的镜像标签，不触发滚动重启。这种情况下集群里的镜像标签会落后于提交号，两者内容相同。

镜像分发时 `node-b` 上 `docker save` 直接导入本机 containerd，`node-a` 由 `node-b` 直传并走 zstd 压缩，不经过执行脚本的机器。

镜像标签取提交号，回滚就是把某个旧标签重新 apply；两台节点各保留当前与上一版。

## 配置

- `config.toml`：默认值，源文件在 `/opt/njupt/config/config.toml`，由 `deploy/configmaps.sh` 同步成 ConfigMap。探活目标在 `[[watchdog.targets]]` 中配置（支持 `http` / `tcp` / `pg` 三类目标）。
- `settings` 表：控制台可改的 `reading.*` 与通道列表，保存后立即生效、其余副本在数秒内跟上。
- 通道列表存在 `settings` 的 `channels.items`（JSON 数组）：每项一个类型（邮件、QQ 官方机器人、QQ OneBot），带自己的凭据、收件人、启用状态与发送模式（总是发 / 兜底），在控制台「通知通道」增删改。旧版平铺的 `channels.*` 键在第一次读到列表时自动迁成列表项，旧键保留不删。QQ 官方机器人的回调地址填 `https://<看板域名>/api/qqbot` 并订阅全部事件；个人主体的机器人只能给「开发体验用户」发消息。
- 其余凭据走 Secret `njupt-env`（见 `env.example`）。数据库角色分三种：`njupt_app` 只有增删改查（应用与后台都用它），`njupt_migrator` 属于属主角色、能改表结构（只在跑迁移时用），`njupt` 供采集端使用。

## 库跟随

web 侧的 `lib/db-failover.ts` 每 10 秒探测两台库的 `pg_is_in_recovery()`：可写优先，没有可写就退到可读的副库。主库故障时看板仍可渲染；在 `node-a` 执行 `pg_ctlcluster 18 main promote` 后写入自动恢复，不需要重启 Pod 或改 k8s 资源。

宿主机 PostgreSQL 的 `listen_addresses` 用 `*`，来源由 `pg_hba.conf` 限制。写到隧道地址时，若 PostgreSQL 先于组网服务启动会绑定失败而只剩 `127.0.0.1`，从库端口与 web 回退随之失效。

## 任务队列

web 只负责投递：`task_queue` 表里 `target=worker` 的任务由 `njupt-worker` 用 `FOR UPDATE SKIP LOCKED` 领取执行，`target=collector` 的任务由笔记本上的采集端执行。结果写回同一行的 `result`，页面轮询 `/job/{id}` 取。超过 10 分钟没被执行的，由定时作业里的一轮过期处理判失败。

## 主库故障切换（promote）

`node-b` 失联时 web 会自动切到 `node-a` 的只读从库（看板可读、写入失败），Python 侧连不到可写库会持续重试。确认 `node-b` 不会回来后：

```bash
# 1. 先 fence：确认 node-b 真的不可用，避免网络分区时双主
ssh root@<primary-ip> "systemctl stop postgresql"   # 或断电

# 2. 在 node-a 提升
sudo pg_ctlcluster 18 main promote
sudo -u root psql -U root -p 5432 -c "select pg_is_in_recovery()"   # 应为 f

# 3. 修 collation（两台 OS 不同代，不修文本排序/索引不可信）
sudo -u root psql -U root -p 5432 -d njupt -c "ALTER DATABASE njupt REFRESH COLLATION VERSION"
sudo -u root psql -U root -p 5432 -d njupt -c "REINDEX DATABASE njupt"

# 4. 验证：web 日志的 [db] active 仍为 standby（此时 node-a 是主库），
#    worker/定时作业/采集端靠多主机自动重连到 node-a，
#    往 task_queue 投一条任务应能 done。
```

`node-b` 恢复后要重建为从库（`pg_basebackup`），不要把它原来的实例直接当主库启动。切换会丢异步复制最后几个事务，属预期。

## 定时作业

`njupt-jobs` 每 2 分钟起一个 Pod，跑 `schedules` 表里这一分钟到点的作业（读报、到期提醒、小时合并、日报、过期清理、链路自检、探活），跑完退出。单个作业的超时写在表里的 `deadline_sec`，超时只影响它自己，同轮其他作业照常。

```bash
kubectl -n njupt get cronjob njupt-jobs
kubectl -n njupt get jobs                          # 最近几轮执行实例
kubectl -n njupt logs job/<job 名> --tail=50       # 单轮日志

# 手动触发某一轮，或只跑一个作业（不看 cron）
kubectl -n njupt create job --from=cronjob/njupt-jobs jobs-manual
kubectl -n njupt exec deploy/njupt-worker -- python3 -m jobs --job reading
```

调度表本身在库里：`select name, cron, last_ok, last_finished_at from schedules order by name`。加一个作业是插一行 + 写一个函数，不改 k8s 清单。

## 回滚

```bash
git revert <commit>
# 只回滚工作负载，不删命名空间、不碰 ConfigMap/Secret
kubectl -n njupt rollout undo deploy/njupt-web
kubectl -n njupt rollout undo deploy/njupt-worker
```

要回到更早的版本就用对应镜像 tag 重新渲染清单；`deploy/apply.sh` 会跳过 `20-secret.example.yaml`，手工 `kubectl apply -f deploy/k8s/` 不会。

数据与配置不动：`settings` 表、ConfigMap 留在集群里不影响旧版本代码。
