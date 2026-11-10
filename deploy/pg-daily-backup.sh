#!/bin/bash
# 宿主 PostgreSQL 的每日备份：整集群 dumpall 兜底 + njupt 单库自定义格式（可单独恢复），镜像到另一台。
# 装到 node-b 的 /usr/local/bin/pg-daily-backup，由 pg-daily-backup.timer 每天触发。
set -euo pipefail
umask 077
D=/var/backups/pg
STAMP=$(date +%Y%m%d)
F="$D/all-$STAMP.sql.gz"
N="$D/njupt-$STAMP.dump"

mkdir -p "$D"

# 整集群：跨库依赖与其它项目一起兜住
sudo -u root pg_dumpall -p 5432 -U root | gzip -9 > "$F.partial"
mv "$F.partial" "$F"
sha256sum "$F" > "$F.sha256"

# 本项目单库：自定义格式，能只恢复一个库或一张表
sudo -u root pg_dump -p 5432 -U root -Fc -d njupt > "$N.partial"
mv "$N.partial" "$N"
sha256sum "$N" > "$N.sha256"

find "$D" -name "all-*.sql.gz*" -mtime +7 -delete
find "$D" -name "njupt-*.dump*" -mtime +30 -delete

rsync -a --delete-delay "$D/" root@192.0.2.10:/var/backups/pg/

cd "$D" && sha256sum -c "$(basename "$F").sha256" && sha256sum -c "$(basename "$N").sha256"
ssh -o BatchMode=yes root@192.0.2.10 \
  "cd /var/backups/pg && sha256sum -c '$(basename "$F").sha256' && sha256sum -c '$(basename "$N").sha256'"

echo "backup ok $(date -Is) cluster=$(stat -c%s "$F") njupt=$(stat -c%s "$N") bytes"
