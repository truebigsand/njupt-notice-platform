-- 投递账本：pushes（Python 写）与 channel_tests（TS 写）合成一张，写点唯一在 channels/index。
-- 每行是「某个通道条目发了一次」：channel_id 到具体的通道实例，item_id 到具体事项。
CREATE TABLE deliveries (
  id           bigserial PRIMARY KEY,
  subject      text NOT NULL DEFAULT '',
  kind         text NOT NULL,
  family       text NOT NULL,
  channel_id   text,
  channel_type text NOT NULL DEFAULT '',
  item_id      bigint REFERENCES items(id) ON DELETE CASCADE,
  due_at       timestamptz(6),
  ok           boolean NOT NULL DEFAULT true,
  note         text NOT NULL DEFAULT '',
  sent_at      timestamptz(6) NOT NULL DEFAULT now()
);

INSERT INTO deliveries (kind, family, channel_type, item_id, due_at, ok, note, sent_at)
SELECT kind, channel, CASE WHEN channel = 'mail' THEN 'smtp' ELSE 'qqbot' END,
       item_id, due_at, ok, note, sent_at
FROM pushes ORDER BY id;

INSERT INTO deliveries (kind, family, channel_id, ok, note, sent_at)
SELECT 'test', 'test', channel, ok, note, ts
FROM channel_tests ORDER BY id;

SELECT setval(pg_get_serial_sequence('deliveries', 'id'), COALESCE((SELECT max(id) FROM deliveries), 1));

DROP TABLE pushes;
DROP TABLE channel_tests;

CREATE INDEX deliveries_item_kind_idx ON deliveries (item_id, kind);
CREATE INDEX deliveries_kind_sent_idx ON deliveries (kind, sent_at DESC);
CREATE INDEX deliveries_channel_idx ON deliveries (channel_id);

ALTER TABLE deliveries OWNER TO njupt_app_owner;
GRANT SELECT, INSERT, UPDATE, DELETE ON deliveries TO njupt_app;
GRANT SELECT, INSERT, UPDATE ON deliveries TO njupt;
