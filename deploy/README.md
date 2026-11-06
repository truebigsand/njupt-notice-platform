# 部署

站点跑在 k3s 的 `njupt` 命名空间里，工作负载固定调度到 `node-b`；数据库是宿主机上的 PostgreSQL 主库，不在集群内。

## 目录

| 路径 | 内容 |
|---|---|
| `docker/web.Dockerfile` | 单镜像：Next standalone + Python（读报/监测/通知循环共用） |
| `deploy/k8s/` | 命名空间、配置卷、web、两个定时任务、通知循环 |
| `deploy/build.sh` | 在 node-b 构建镜像并导入 k3s 的 containerd |
| `deploy/apply.sh` | 在 node-b 替换镜像标签并下发清单 |
| `deploy/deploy.sh` | 本机一条龙：同步源码 → 构建 → 下发 |

## 首次准备

在 node-b 上：

```bash
mkdir -p /var/lib/njupt/config/{console,notice}
# 从旧部署复制 config.toml 与 config.local.toml 到对应目录，属主 1000
chown -R 1000:1000 /var/lib/njupt

# 环境变量 → Secret
kubectl -n njupt create secret generic njupt-env --from-env-file=/opt/njupt/config/njupt.env --dry-run=client -o yaml | kubectl apply -f -
```

`kubectl` 用 `/var/lib/rancher/k3s/bin/k3s kubectl`。

## 发布

```bash
deploy/deploy.sh
```

脚本做的事：`git rev-parse --short HEAD` 作镜像标签；把 `web/`、`jobs/`、`notifier/`、`docker/`、`deploy/` 同步到 node-b 的 `/root/njupt-build`；构建 `njupt-web:<tag>` 并导入 containerd；按标签渲染清单并 apply。

镜像标签与提交一一对应，回滚就是把某个旧标签重新 apply。

## 配置

- `config.toml`：公开默认值，随仓库维护。
- `config.local.toml`：部署私有值（SMTP 口令、QQ 地址、令牌），由控制台的「通知通道」页写入，保存在配置卷里，不入库。
- 其余凭据走 Secret `njupt-env`（见 `env.example`）。

## 定时任务

`njupt-reading` 与 `njupt-monitor` 每 5 分钟各跑一次，等价于原来的两个 systemd timer。手动触发：

```bash
kubectl -n njupt create job --from=cronjob/njupt-reading reading-manual
```

## 回滚

```bash
# 站点
kubectl -n njupt delete -f deploy/k8s/
# 数据与配置不动

# 访问入口
# 1Panel 站点 notice.example.com 的上游改回旧地址
```

旧 systemd 部署在观察期内保持可启动：`systemctl start njupt-web njupt-notice-notifier njupt-jobs-reading.timer njupt-jobs-monitor.timer`，采集端 `PGPORT` 改回旧库端口即可。
