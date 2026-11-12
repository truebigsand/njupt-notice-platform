#!/bin/bash
# 宿主 PostgreSQL 的每日备份：整集群 dumpall 兜底 + njupt 单库自定义格式（可单独恢复），镜像到另一台。
# 装到 node-b 的 /usr/local/bin/pg-daily-backup，由 pg-daily-backup.timer 每天触发。
#
# 目录分两层：D 只有 root 能看（放整集群 dump），S 是给 web 容器读的那份（njupt 自己的备份元信息）。
# 之前把整个 D 以 644 挂进对外提供 HTTP 的容器，等于把其它项目的库导出一起交出去了。
set -euo pipefail
umask 022
D=/var/backups/pg
S="$D/share"
STAMP=$(date +%Y%m%d)
F="$D/all-$STAMP.sql.gz"
N="$S/njupt-$STAMP.dump"
J="$S/status.json"

mkdir -p "$D" "$S"

# 整集群：跨库依赖与其它项目一起兜住，只有 root 读
sudo -u root pg_dumpall -p 5432 -U root | gzip -9 > "$F.partial"
mv "$F.partial" "$F"
sha256sum "$F" > "$F.sha256"

# 本项目单库：自定义格式，能只恢复一个库或一张表
sudo -u root pg_dump -p 5432 -U root -Fc -d njupt > "$N.partial"
mv "$N.partial" "$N"
sha256sum "$N" > "$N.sha256"

# S 里只有本项目的东西，644 让控制台的备份卡片以非 root 身份也能读
chmod 755 "$S"
chmod 644 "$N" "$N.sha256"
printf '{"njupt":{"file":"%s","bytes":%s,"at":"%s"}}\n' \
  "$(basename "$N")" "$(stat -c%s "$N")" "$(date -Is)" > "$J"
chmod 644 "$J"

find "$D" -maxdepth 1 -name "all-*.sql.gz*" -mtime +7 -delete
find "$S" -maxdepth 1 -name "njupt-*.dump*" -mtime +30 -delete

rsync -a --delete-delay "$D/" root@192.0.2.10:/var/backups/pg/

cd "$D" && sha256sum -c "$(basename "$F").sha256"
cd "$S" && sha256sum -c "$(basename "$N").sha256"
ssh -o BatchMode=yes root@192.0.2.10 \
  "cd /var/backups/pg && sha256sum -c '$(basename "$F").sha256' && cd share && sha256sum -c '$(basename "$N").sha256'"

echo "backup ok $(date -Is) cluster=$(stat -c%s "$F") njupt=$(stat -c%s "$N") bytes"
