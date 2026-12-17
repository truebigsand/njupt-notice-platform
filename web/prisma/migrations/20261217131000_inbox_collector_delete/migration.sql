-- 采集端（njupt）用 inbox 当 WAL：消息落库成功后要删掉对应行，但它只有 SELECT/INSERT/UPDATE。
-- 删除失败会让已处理的消息在每次启动时被重新捞出来重放，这里补上删除权限。
GRANT DELETE ON inbox TO njupt;
