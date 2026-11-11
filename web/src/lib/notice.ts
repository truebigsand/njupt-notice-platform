import { db } from "./db"

export const JOB_CHANNEL = "njupt_job"

export const STATUSES = [
  { key: "new", label: "待办" },
  { key: "done", label: "已完成" },
  { key: "ignored", label: "已忽略" },
  { key: "expired", label: "已过期" },
] as const

export type StatusKey = (typeof STATUSES)[number]["key"]

/** 这些枚举只在后台流转，界面上一律显示中文：看板是公开的，不该让访客读到内部取值。 */
const JOB_KINDS: Record<string, string> = {
  flush: "整理消息",
  history: "回溯历史",
  group: "刷新群列表",
  item: "重新分析",
  whitelist: "刷新白名单",
  "reading.preview": "预览读报",
  "reading.send": "发送读报",
  "reading.by_url": "按链接发送",
}

const CHANNELS: Record<string, string> = { qq: "QQ", mail: "邮件" }

const PUSH_KINDS: Record<string, string> = {
  new: "新事项",
  digest: "每日摘要",
  hourly: "小时合并",
  console: "控制台测试",
  item: "事项通知",
  reading: "读报推送",
}

const kindLabel = (table: Record<string, string>, value: string) => table[value] ?? "其他"

export const jobLabel = (kind: string) => kindLabel(JOB_KINDS, kind)
export const channelLabel = (channel: string) => kindLabel(CHANNELS, channel)
export const pushKindLabel = (kind: string) => {
  if (kind.startsWith("due")) return "到期提醒"
  return kindLabel(PUSH_KINDS, kind)
}

/** 停用群的事项不进列表。条件直接写进各页 SQL：跨模块传 Prisma.sql 片段在打包后会丢类型。 */

/** 把任务排进队列后立刻返回，不等执行结果。插入与通知在一条语句里，不会只写一半。 */
export async function submitJob(kind: string, arg = "", target = "collector"): Promise<number> {
  const rows = await db.$queryRaw<Array<{ id: bigint }>>`
    WITH j AS (
      INSERT INTO task_queue (kind, arg, target, state) VALUES (${kind}, ${arg}, ${target}, 'queued') RETURNING id
    ), n AS (
      SELECT pg_notify(${JOB_CHANNEL}, (SELECT id::text FROM j)) AS sent
    )
    SELECT j.id FROM j, n`
  return Number(rows[0].id)
}


export async function jobState(jid: number) {
  const rows = await db.$queryRaw<Array<{ state: string; result: string }>>`
    SELECT state, result FROM task_queue WHERE id = ${jid}`
  return rows[0] ?? null
}

export type JobView = { id: number; state: string; result: string; kind: string } | null

export async function jobOf(param: string | undefined): Promise<JobView> {
  if (!param || !/^\d+$/.test(param)) return null
  const rows = await db.$queryRaw<Array<{ id: bigint; state: string; result: string; kind: string }>>`
    SELECT id, state, result, kind FROM task_queue WHERE id = ${Number(param)}`
  const row = rows[0]
  return row ? { id: Number(row.id), state: row.state, result: row.result, kind: row.kind } : null
}
