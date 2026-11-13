-- 新建的表默认归 migrator 所有、且没有授权，应用角色读不到（schedules 上线后第一轮 runner 就报
-- permission denied）。这里补一次授权，并把 migrator 以后的默认权限也定下来，
-- 免得每建一张表都忘一遍。
ALTER TABLE schedules OWNER TO njupt_app_owner;

GRANT SELECT, INSERT, UPDATE, DELETE ON schedules TO njupt_app;
GRANT SELECT, INSERT, UPDATE ON schedules TO njupt;

ALTER DEFAULT PRIVILEGES FOR ROLE njupt_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO njupt_app;
ALTER DEFAULT PRIVILEGES FOR ROLE njupt_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO njupt;
ALTER DEFAULT PRIVILEGES FOR ROLE njupt_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO njupt_app;
ALTER DEFAULT PRIVILEGES FOR ROLE njupt_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO njupt;
