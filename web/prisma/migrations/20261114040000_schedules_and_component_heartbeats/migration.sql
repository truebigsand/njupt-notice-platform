-- 调度表：什么时候跑由数据回答，不再散在各作业函数体里。
-- 一轮 runner 查这张表决定跑谁；加一个定时任务等于插一行 + 写一个函数。
-- cron 的粒度必须落在 runner 的 2 分钟栅格上（偶数分钟），否则永远不会被命中。
CREATE TABLE schedules (
  name             text PRIMARY KEY,
  cron             text NOT NULL,
  deadline_sec     integer NOT NULL DEFAULT 240,
  enabled          boolean NOT NULL DEFAULT true,
  last_started_at  timestamptz,
  last_finished_at timestamptz,
  last_ok          boolean,
  note             text NOT NULL DEFAULT ''
);

INSERT INTO schedules (name, cron, deadline_sec, note) VALUES
  ('reading',          '*/10 * * * *', 300, '读报：18:30 触发，每 10 分钟重试，23:50 告警'),
  ('notify.due',       '*/10 * * * *', 120, '到期提醒 72/24/2 小时'),
  ('notify.hourly',    '*/10 * * * *', 120, '新事项小时合并（55 分钟内不重复）'),
  ('notify.digest',    '*/10 * * * *', 180, '每日摘要 21:00 之后'),
  ('notify.expire',    '*/30 * * * *',  60, '过期标记、任务超时、保留期清理'),
  ('notify.collector', '*/10 * * * *',  60, '采集端掉线告警'),
  ('notify.push',      '*/30 * * * *',  60, '推送出口连续失败告警'),
  ('monitor',          '*/10 * * * *', 240, '服务自检'),
  ('watchdog',         '*/2 * * * *',  180, '外部探针与告警');

-- 心跳自报身份与失效阈值：判活不再靠 id 数字，也不再各处各写一个阈值。
ALTER TABLE heartbeats ADD COLUMN component        text;
ALTER TABLE heartbeats ADD COLUMN stale_after_sec  integer NOT NULL DEFAULT 900;
ALTER TABLE heartbeats ADD COLUMN component_kind   text NOT NULL DEFAULT 'scheduled';

UPDATE heartbeats SET component = 'collector', component_kind = 'daemon',    stale_after_sec = 600  WHERE id = 1;
UPDATE heartbeats SET component = 'runner',    component_kind = 'scheduled', stale_after_sec = 720, source = '定时任务' WHERE id = 2;
UPDATE heartbeats SET component = 'worker',    component_kind = 'daemon',    stale_after_sec = 720  WHERE id = 3;
UPDATE heartbeats SET component = 'reading',   component_kind = 'scheduled', stale_after_sec = 900  WHERE id = 4;
UPDATE heartbeats SET component = 'monitor',   component_kind = 'scheduled', stale_after_sec = 900  WHERE id = 5;

ALTER TABLE heartbeats ALTER COLUMN component SET NOT NULL;
CREATE UNIQUE INDEX heartbeats_component_key ON heartbeats (component);
