-- 表名去掉域前缀：每个名字自己说明领域，不再靠前缀分组。
-- 排序上把带共同前缀的长名字排在前面，避免误伤。
ALTER TABLE notice_item_sources RENAME TO item_sources;
ALTER TABLE notice_item_files RENAME TO item_files;
ALTER TABLE notice_digest_notes RENAME TO digest_notes;
ALTER TABLE notice_items RENAME TO items;
ALTER TABLE notice_groups RENAME TO groups;
ALTER TABLE notice_pushes RENAME TO pushes;
ALTER TABLE reading_articles RENAME TO articles;
ALTER TABLE reading_sends RENAME TO sends;
ALTER TABLE monitor_channel_tests RENAME TO channel_tests;
ALTER TABLE monitor_status RENAME TO probe_status;
ALTER TABLE collector_inbox RENAME TO inbox;
ALTER TABLE collector_gaps RENAME TO gaps;
ALTER TABLE collector_heartbeats RENAME TO heartbeats;
ALTER TABLE job_queue RENAME TO task_queue;
ALTER TABLE app_settings RENAME TO settings;
ALTER TABLE system_events RENAME TO events;

-- 索引与约束名跟着表名走，否则会留下一堆 notice_*_pkey。
-- 逐个改名，撞名或已改过的跳过，不让一条失败挡住整个迁移。
DO $$
DECLARE
  r record;
  newname text;
BEGIN
  FOR r IN
    SELECT c.relname AS idx, t.relname AS tbl
    FROM pg_class c
    JOIN pg_index i ON i.indexrelid = c.oid
    JOIN pg_class t ON t.oid = i.indrelid
    WHERE t.relname IN ('items', 'groups', 'item_sources', 'item_files', 'pushes', 'digest_notes',
                        'articles', 'sends', 'channel_tests', 'probe_status', 'inbox', 'gaps',
                        'heartbeats', 'task_queue', 'settings', 'events')
      AND i.indisvalid
  LOOP
    newname := regexp_replace(
      r.idx,
      '^(notice_item_sources|notice_item_files|notice_digest_notes|notice_items|notice_groups|notice_pushes|reading_articles|reading_sends|monitor_channel_tests|monitor_status|collector_inbox|collector_gaps|collector_heartbeats|job_queue|app_settings|system_events)_',
      r.tbl || '_'
    );
    IF newname = r.idx THEN
      CONTINUE;
    END IF;
    BEGIN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', r.idx, newname);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'index rename skipped: % -> % (%)', r.idx, newname, SQLERRM;
    END;
  END LOOP;
END $$;
