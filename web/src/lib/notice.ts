import { Prisma } from "@/generated/prisma"

import { db } from "./db"

export const JOB_CHANNEL = "njupt_job"

export const STATUSES = [
  { key: "new", label: "待办" },
  { key: "done", label: "已完成" },
  { key: "ignored", label: "已忽略" },
  { key: "expired", label: "已过期" },
] as const

export type StatusKey = (typeof STATUSES)[number]["key"]

/** 停用群的事项不进列表；重新启用即回来。 */
export const VISIBLE = Prisma.sql`NOT EXISTS (SELECT 1 FROM notice_groups g WHERE g.id = i.group_id AND NOT g.enabled)`

/** 把任务排进队列后立刻返回，不等执行结果。 */
export async function submitJob(kind: string, arg = "", target = "collector"): Promise<number> {
  const rows = await db.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO job_queue (kind, arg, target, state) VALUES (${kind}, ${arg}, ${target}, 'queued') RETURNING id`
  const id = rows[0].id
  await db.$executeRaw`SELECT pg_notify(${JOB_CHANNEL}, ${String(id)})`
  return Number(id)
}


export async function jobState(jid: number) {
  const rows = await db.$queryRaw<Array<{ state: string; result: string }>>`
    SELECT state, result FROM job_queue WHERE id = ${jid}`
  return rows[0] ?? null
}

export type JobView = { id: number; state: string; result: string; kind: string } | null

export async function jobOf(param: string | undefined): Promise<JobView> {
  if (!param || !/^\d+$/.test(param)) return null
  const rows = await db.$queryRaw<Array<{ id: bigint; state: string; result: string; kind: string }>>`
    SELECT id, state, result, kind FROM job_queue WHERE id = ${Number(param)}`
  const row = rows[0]
  return row ? { id: Number(row.id), state: row.state, result: row.result, kind: row.kind } : null
}
