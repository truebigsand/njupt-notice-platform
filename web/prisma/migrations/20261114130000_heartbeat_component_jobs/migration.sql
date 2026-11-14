-- 定时作业入口从 jobs/runner.py 改为 python3 -m jobs，心跳组件随之改名。
-- 命名规则：包名 = 部署单元 = 心跳组件名（collector / worker / jobs）。
UPDATE heartbeats SET component = 'jobs', source = '定时作业' WHERE component = 'runner';
