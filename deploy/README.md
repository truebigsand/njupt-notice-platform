# 部署

站点跑在 k3s 的 `njupt` 命名空间；web 两个副本分别落在 node-a/node-b 两台节点。数据库是宿主机上的 PostgreSQL 主库（node-b:5432）与异步副库（node-a:5432），不在集群内。

## 目录

| 路径 | 内容 |
|---|---|
| `docker/web.Dockerfile` | 站点镜像：Node + Next standalone |
| `docker/worker.Dockerfile` | 后台镜像：Python（读报/监测/通知循环/任务 worker） |
| `deploy/k8s/` | 命名空间、web、worker、两个定时任务、通知循环 |
| `deploy/configmaps.sh` | 把 `/opt/njupt/config/config.toml` 同步成 ConfigMap |
| `deploy/build.sh` | 在 node-b 构建两个镜像并导入 k3s 的 containerd |
| `deploy/apply.sh` | 在 node-b 替换镜像标签并下发清单 |
| `deploy/deploy.sh` | 本机一条龙：同步源码 → 构建 → 推到两台 → 下发 |

## 首次准备

在 node-b 上：

```bash
mkdir -p /opt/njupt/config
# 放入合并后的 config.toml（channels/reading/collector/ingest/extract/notify/retention）

bash deploy/configmaps.sh

kubectl -n njupt create secret generic njupt-env --from-env-file=/opt/njupt/config/njupt.env --dry-run=client -o yaml | kubectl apply -f -
```

`kubectl` 用 `/var/lib/rancher/k3s/bin/k3s kubectl`。

## 发布

```bash
deploy/deploy.sh
```

脚本做的事：`git rev-parse --short HEAD` 作镜像标签；同步 `web/`、`jobs/`、`notifier/`、`docker/`、`deploy/` 到 node-b；构建 `njupt-web:<tag>` 与 `njupt-worker:<tag>`；把两个镜像推到 node-a 与 node-b 的 containerd；按标签渲染清单并 apply。任一台缺任一镜像都会部署失败。

镜像标签与提交一一对应，回滚就是把某个旧标签重新 apply。

## 配置

- `config.toml`：默认值，源文件在 `/opt/njupt/config/config.toml`，由 `deploy/configmaps.sh` 同步成 ConfigMap。
- `app_settings` 表：控制台可改的 `channels.*` 与 `reading.*`，保存后本进程立即生效、其余副本 5 秒内同步。
- 其余凭据走 Secret `njupt-env`（见 `env.example`）。数据库登录角色统一为 `njupt_app`，采集端用 `njupt`。

## 库跟随

web 侧的 `lib/db-failover.ts` 每 10 秒探测两台库的 `pg_is_in_recovery()`：可写优先，没有可写就退到可读的副库。主库故障时看板仍可渲染；在 node-a 执行 `pg_ctlcluster 18 main promote` 后写入自动恢复，不需要重启 Pod 或改 k8s 资源。

## 任务队列

web 只负责投递：`job_queue` 表里 `target=worker` 的任务由 `njupt-worker` 用 `FOR UPDATE SKIP LOCKED` 领取执行，`target=collector` 的任务由笔记本上的采集端执行。结果写回同一行的 `result`，页面轮询 `/job/{id}` 取。超过 10 分钟没被执行的，通知循环会判失败。

## 定时任务

`njupt-reading` 与 `njupt-monitor` 每 5 分钟各跑一次。手动触发：

```bash
kubectl -n njupt create job --from=cronjob/njupt-reading reading-manual
```

## 回滚

```bash
git revert <commit>
# 只回滚工作负载，不删命名空间、不碰 ConfigMap/Secret
kubectl -n njupt rollout undo deploy/njupt-web
kubectl -n njupt rollout undo deploy/njupt-worker
kubectl -n njupt rollout undo deploy/njupt-notifier
```

要回到更早的版本就用对应镜像 tag 重新渲染清单；`deploy/apply.sh` 会跳过 `20-secret.example.yaml`，手工 `kubectl apply -f deploy/k8s/` 不会。

数据与配置不动：`app_settings` 表、ConfigMap 留在集群里不影响旧版本代码。
