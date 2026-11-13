-- 提醒记录带上当时那一档对应的截止时间：
-- 同一档同一截止只发一次，改期后截止变了才会重新提醒。
ALTER TABLE pushes ADD COLUMN due_at timestamptz;

UPDATE pushes p
   SET due_at = i.due_at
  FROM items i
 WHERE i.id = p.item_id AND p.kind LIKE 'due%';
