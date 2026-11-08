#!/bin/bash
# 宿主 PostgreSQL 的每日全量逻辑备份，并镜像到另一台（rm1 = node-a）。
# 装到 node-b 的 /usr/local/bin/pg-daily-backup，由 pg-daily-backup.timer 每天触发。
set -euo pipefail
D=/var/backups/pg
STAMP=$(date +%Y%m%d)
F="$D/all-$STAMP.sql.gz"

mkdir -p "$D"
sudo -u root pg_dumpall -p 5432 -U root | gzip -9 > "$F.partial"
mv "$F.partial" "$F"
sha256sum "$F" > "$F.sha256"

find "$D" -name "all-*.sql.gz" -mtime +7 -delete
find "$D" -name "all-*.sql.gz.sha256" -mtime +7 -delete

rsync -a --delete-delay "$D/" root@192.0.2.10:/var/backups/pg/

cd "$D" && sha256sum -c "$(basename "$F").sha256"
ssh -o BatchMode=yes root@192.0.2.10 "cd /var/backups/pg && sha256sum -c '$(basename "$F").sha256'"

echo "backup ok $(date -Is) $(stat -c%s "$F") bytes"
