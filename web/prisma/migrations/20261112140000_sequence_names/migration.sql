-- 裸 SQL 插入 settings 时不写 updated_at 也能成功；之前只有 Prisma 的 @updatedAt 在客户端补值。
ALTER TABLE settings ALTER COLUMN updated_at SET DEFAULT now();

-- 序列名跟着表名走。上一步只改了表、索引和外键，pg_dump 和报错里还会露出旧前缀。
-- heartbeats 与 settings 的主键不是自增 id（分别是 smallint 与 text key），没有序列，不在此列。
ALTER SEQUENCE notice_items_id_seq RENAME TO items_id_seq;
ALTER SEQUENCE notice_item_sources_id_seq RENAME TO item_sources_id_seq;
ALTER SEQUENCE notice_item_files_id_seq RENAME TO item_files_id_seq;
ALTER SEQUENCE notice_pushes_id_seq RENAME TO pushes_id_seq;
ALTER SEQUENCE notice_digest_notes_id_seq RENAME TO digest_notes_id_seq;
ALTER SEQUENCE reading_articles_id_seq RENAME TO articles_id_seq;
ALTER SEQUENCE reading_sends_id_seq RENAME TO sends_id_seq;
ALTER SEQUENCE monitor_channel_tests_id_seq RENAME TO channel_tests_id_seq;
ALTER SEQUENCE collector_gaps_id_seq RENAME TO gaps_id_seq;
ALTER SEQUENCE collector_inbox_id_seq RENAME TO inbox_id_seq;
ALTER SEQUENCE job_queue_id_seq RENAME TO task_queue_id_seq;
ALTER SEQUENCE system_events_id_seq RENAME TO events_id_seq;
