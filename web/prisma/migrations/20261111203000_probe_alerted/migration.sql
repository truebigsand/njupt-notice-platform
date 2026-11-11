-- 上次发告警的时间，用来实现「持续故障每 60 分钟提醒一次」。
ALTER TABLE probe_status ADD COLUMN IF NOT EXISTS alerted_at timestamptz;
