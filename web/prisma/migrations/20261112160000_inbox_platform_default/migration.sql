-- 微信桥不再接入，收件箱只收 QQ 采集端的消息，默认值跟上。
ALTER TABLE inbox ALTER COLUMN platform SET DEFAULT 'qq';
