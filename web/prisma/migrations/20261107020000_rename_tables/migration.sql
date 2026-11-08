-- 表名按「归属_实体」重排；两张同构事件表合并成 system_events

BEGIN;

-- 1. 合并事件：结构相同，source 已能区分来源（monitor/reading/collector/notifier/...）
INSERT INTO events (ts, level, source, message)
SELECT ts, level, source, message FROM notice_events;
DROP TABLE notice_events;

-- 2. 表改名
ALTER TABLE items RENAME TO notice_items;
ALTER TABLE item_sources RENAME TO notice_item_sources;
ALTER TABLE item_files RENAME TO notice_item_files;
ALTER TABLE groups RENAME TO notice_groups;
ALTER TABLE pushes RENAME TO notice_pushes;
ALTER TABLE digest_notes RENAME TO notice_digest_notes;
ALTER TABLE readings RENAME TO reading_articles;
ALTER TABLE reading_pushes RENAME TO reading_sends;
ALTER TABLE channel_tests RENAME TO monitor_channel_tests;
ALTER TABLE events RENAME TO system_events;
ALTER TABLE heartbeat RENAME TO collector_heartbeats;
ALTER TABLE gaps RENAME TO collector_gaps;
ALTER TABLE ext_inbox RENAME TO collector_inbox;
ALTER TABLE jobs RENAME TO job_queue;
ALTER TABLE settings RENAME TO app_settings;

-- 3. 序列改名
ALTER SEQUENCE items_id_seq RENAME TO notice_items_id_seq;
ALTER SEQUENCE item_sources_id_seq RENAME TO notice_item_sources_id_seq;
ALTER SEQUENCE item_files_id_seq RENAME TO notice_item_files_id_seq;
ALTER SEQUENCE pushes_id_seq RENAME TO notice_pushes_id_seq;
ALTER SEQUENCE digest_notes_id_seq RENAME TO notice_digest_notes_id_seq;
ALTER SEQUENCE readings_id_seq RENAME TO reading_articles_id_seq;
ALTER SEQUENCE reading_pushes_id_seq RENAME TO reading_sends_id_seq;
ALTER SEQUENCE channel_tests_id_seq RENAME TO monitor_channel_tests_id_seq;
ALTER SEQUENCE events_id_seq RENAME TO system_events_id_seq;
ALTER SEQUENCE gaps_id_seq RENAME TO collector_gaps_id_seq;
ALTER SEQUENCE ext_inbox_id_seq RENAME TO collector_inbox_id_seq;
ALTER SEQUENCE jobs_id_seq RENAME TO job_queue_id_seq;

-- 4. 主键/唯一约束改名
ALTER TABLE notice_items RENAME CONSTRAINT items_pkey TO notice_items_pkey;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'items_fingerprint_key') THEN
    ALTER TABLE notice_items RENAME CONSTRAINT items_fingerprint_key TO notice_items_fingerprint_key;
  ELSE
    ALTER INDEX items_fingerprint_key RENAME TO notice_items_fingerprint_key;
  END IF;
END $$;

ALTER TABLE notice_item_sources RENAME CONSTRAINT item_sources_pkey TO notice_item_sources_pkey;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'item_sources_item_id_message_id_key') THEN
    ALTER TABLE notice_item_sources RENAME CONSTRAINT item_sources_item_id_message_id_key TO notice_item_sources_item_id_message_id_key;
  ELSE
    ALTER INDEX item_sources_item_id_message_id_key RENAME TO notice_item_sources_item_id_message_id_key;
  END IF;
END $$;
ALTER TABLE notice_item_sources RENAME CONSTRAINT item_sources_item_id_fkey TO notice_item_sources_item_id_fkey;

ALTER TABLE notice_item_files RENAME CONSTRAINT item_files_pkey TO notice_item_files_pkey;
ALTER TABLE notice_item_files RENAME CONSTRAINT item_files_item_id_fkey TO notice_item_files_item_id_fkey;

ALTER TABLE notice_groups RENAME CONSTRAINT groups_pkey TO notice_groups_pkey;

ALTER TABLE notice_pushes RENAME CONSTRAINT pushes_pkey TO notice_pushes_pkey;
ALTER TABLE notice_pushes RENAME CONSTRAINT pushes_item_id_fkey TO notice_pushes_item_id_fkey;

ALTER TABLE notice_digest_notes RENAME CONSTRAINT digest_notes_pkey TO notice_digest_notes_pkey;

ALTER TABLE reading_articles RENAME CONSTRAINT readings_pkey TO reading_articles_pkey;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'readings_url_key') THEN
    ALTER TABLE reading_articles RENAME CONSTRAINT readings_url_key TO reading_articles_url_key;
  ELSE
    ALTER INDEX readings_url_key RENAME TO reading_articles_url_key;
  END IF;
END $$;

ALTER TABLE reading_sends RENAME CONSTRAINT reading_pushes_pkey TO reading_sends_pkey;
ALTER TABLE reading_sends RENAME CONSTRAINT reading_pushes_reading_id_fkey TO reading_sends_reading_id_fkey;

ALTER TABLE monitor_channel_tests RENAME CONSTRAINT channel_tests_pkey TO monitor_channel_tests_pkey;

ALTER TABLE system_events RENAME CONSTRAINT events_pkey TO system_events_pkey;

ALTER TABLE collector_heartbeats RENAME CONSTRAINT heartbeat_pkey TO collector_heartbeats_pkey;

ALTER TABLE collector_gaps RENAME CONSTRAINT gaps_pkey TO collector_gaps_pkey;

ALTER TABLE collector_inbox RENAME CONSTRAINT ext_inbox_pkey TO collector_inbox_pkey;

ALTER TABLE job_queue RENAME CONSTRAINT jobs_pkey TO job_queue_pkey;

ALTER TABLE app_settings RENAME CONSTRAINT settings_pkey TO app_settings_pkey;

-- 5. 普通索引改名
ALTER INDEX items_group_idx RENAME TO notice_items_group_idx;
ALTER INDEX items_status_due_idx RENAME TO notice_items_status_due_idx;
ALTER INDEX item_files_unique_idx RENAME TO notice_item_files_unique_idx;
ALTER INDEX item_files_item_idx RENAME TO notice_item_files_item_idx;
ALTER INDEX pushes_item_kind_idx RENAME TO notice_pushes_item_kind_idx;
ALTER INDEX digest_notes_day_idx RENAME TO notice_digest_notes_day_idx;
ALTER INDEX reading_pushes_kind_idx RENAME TO reading_sends_kind_idx;
ALTER INDEX ext_inbox_pending_idx RENAME TO collector_inbox_pending_idx;
ALTER INDEX jobs_created_idx RENAME TO job_queue_created_idx;

COMMIT;
