#!/bin/bash
# 宿主 PostgreSQL 的每日备份：整集群 dumpall 兜底 + njupt 单库自定义格式（可单独恢复），镜像到另一台。
# 装到主库节点的 /usr/local/bin/pg-daily-backup，由 pg-daily-backup.timer 每天触发。
# 需通过环境变量 STANDBY_HOST 指定异机同步目标（如 root@192.0.2.10）。
#
# 目录分两层：D 只有 root 能看（放整集群 dump），S 是给 web 容器读的那份（本项目备份 + 元信息）。
# 之前把整个 D 以 644 挂进对外提供 HTTP 的容器，等于把其它项目的库导出一起交出去了。
set -euo pipefail
umask 022
D=/var/backups/pg
S="$D/share"
STAMP=$(date +%Y%m%d)
F="$D/all-$STAMP.sql.gz"
N="$S/njupt-$STAMP.dump"
J="$S/status.json"

# 权限靠 mkdir/chmod 显式给，不靠 umask 碰运气
install -d -m 700 "$D"
install -d -m 755 "$S"

# 整集群：跨库依赖与其它项目一起兜住，只有 root 读
sudo -u root pg_dumpall -p 5432 -U root | gzip -9 > "$F.partial"
mv "$F.partial" "$F"
chmod 600 "$F"
sha256sum "$F" > "$F.sha256"
chmod 600 "$F.sha256"

# 本项目单库：自定义格式，能只恢复一个库或一张表
sudo -u root pg_dump -p 5432 -U root -Fc -d njupt > "$N.partial"
mv "$N.partial" "$N"
sha256sum "$N" > "$N.sha256"

# S 里只有本项目的东西，644 让控制台的备份卡片以非 root 身份也能读。
# 整集群那份不进来，只把它的名字/大小/时间写进 status.json，卡片据此判断新鲜度。
chmod 755 "$S"
chmod 644 "$N" "$N.sha256"
NOW=$(date -Is)
printf '{"cluster":{"file":"%s","bytes":%s,"at":"%s"},"njupt":{"file":"%s","bytes":%s,"at":"%s"}}\n' \
  "$(basename "$F")" "$(stat -c%s "$F")" "$NOW" \
  "$(basename "$N")" "$(stat -c%s "$N")" "$NOW" > "$J"
chmod 644 "$J"

find "$D" -maxdepth 1 -name "all-*.sql.gz*" -mtime +7 -delete
find "$S" -maxdepth 1 -name "njupt-*.dump*" -mtime +30 -delete

STANDBY_HOST=${STANDBY_HOST:?请设置 STANDBY_HOST（从库节点 SSH 地址）}
rsync -a --delete-delay "$D/" "$STANDBY_HOST:/var/backups/pg/"

cd "$D" && sha256sum -c "$(basename "$F").sha256"
cd "$S" && sha256sum -c "$(basename "$N").sha256"
ssh -o BatchMode=yes "$STANDBY_HOST" \
  "cd /var/backups/pg && sha256sum -c '$(basename "$F").sha256' && cd share && sha256sum -c '$(basename "$N").sha256'"

echo "backup ok $(date -Is) cluster=$(stat -c%s "$F") njupt=$(stat -c%s "$N") bytes"
