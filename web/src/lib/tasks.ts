/** task_queue 的提交与查询。页面的每个动作从这里下发，采集端和 worker 各自来领。 */

import { db } from "./db"

export const JOB_CHANNEL = "njupt_job"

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
