-- 外键名跟着表名走。上一步只改了索引，约束名还留着旧前缀，
-- 与 schema 里 Prisma 的默认命名不一致，会被下一次 migrate diff 判成漂移。
ALTER TABLE item_files RENAME CONSTRAINT notice_item_files_item_id_fkey TO item_files_item_id_fkey;
ALTER TABLE item_sources RENAME CONSTRAINT notice_item_sources_item_id_fkey TO item_sources_item_id_fkey;
ALTER TABLE pushes RENAME CONSTRAINT notice_pushes_item_id_fkey TO pushes_item_id_fkey;
ALTER TABLE sends RENAME CONSTRAINT reading_sends_reading_id_fkey TO sends_reading_id_fkey;
