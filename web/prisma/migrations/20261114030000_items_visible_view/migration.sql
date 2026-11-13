-- 「停用群的事项不参与展示与状态流转」原先在 web 侧 6 处查询里各写一遍，
-- Python 侧的 expire 漏掉了这条。规则收进视图，调用方只写 FROM items_visible。
CREATE VIEW items_visible AS
SELECT i.*
FROM items i
WHERE NOT EXISTS (
  SELECT 1 FROM groups g WHERE g.id = i.group_id AND NOT g.enabled
);

-- 与其余对象保持同一个属主，避免以后 ALTER 时 owner 不一致
ALTER VIEW items_visible OWNER TO njupt_app_owner;

-- 视图按属主权限执行，两个应用角色只需要视图本身的 SELECT
GRANT SELECT ON items_visible TO njupt_app;
GRANT SELECT ON items_visible TO njupt;
