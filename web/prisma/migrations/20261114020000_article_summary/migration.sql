-- 读报的 AI 摘要：英文与中文各一段，每段三部分（介绍 / 细节 / 评论）
ALTER TABLE articles ADD COLUMN summary_en jsonb;
ALTER TABLE articles ADD COLUMN summary_zh jsonb;
ALTER TABLE articles ADD COLUMN summary_at timestamptz;
