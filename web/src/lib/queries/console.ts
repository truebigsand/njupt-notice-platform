/** 控制台三页（概览 / 通知看板 / 监测）共用的读模型。
 *
 * 这几个统计原先在 pages 里各写一遍，两处 COUNT 逐字相同、阈值各写一份，
 * 同一个组件能在两个页面上得出相反结论。收拢到这里之后只可能有一种答案。
 */

import { db } from "@/lib/db"

export async function probes() {
  return db.probe_status.findMany({ orderBy: [{ ok: "asc" }, { name: "asc" }] })
}

export async function beats() {
  return db.heartbeats.findMany({ orderBy: { id: "asc" } })
}

/** 近 24 小时的采集缺口。 */
export async function gapSummary(): Promise<{ n: number; missing: number }> {
  const rows = await db.$queryRaw<Array<{ n: bigint; missing: bigint }>>`
    SELECT count(*) AS n, coalesce(sum(missing), 0) AS missing FROM gaps
    WHERE detected_at > now() - interval '24 hours'`
  return { n: Number(rows[0]?.n ?? 0), missing: Number(rows[0]?.missing ?? 0) }
}

export async function recentGaps(take: number) {
  return db.gaps.findMany({ orderBy: { detected_at: "desc" }, take })
}

export async function recentEvents(take: number) {
  return db.events.findMany({ orderBy: { ts: "desc" }, take })
}

export async function alerts(take: number) {
  return db.events.findMany({
    where: { level: { in: ["warn", "error"] } },
    orderBy: { ts: "desc" },
    take,
  })
}

/** 模型消耗：本月合计 + 最近每日明细。
 *
 * 分隔按北京时间算：数据库会话默认 Etc/UTC，直接 date_trunc('day', ts) 会把
 * 00:00–08:00 的调用记到前一天、月初那 8 小时算进上个月。
 */
export async function llmStats(): Promise<{
  month: Record<string, unknown>
  days: Array<Record<string, unknown>>
}> {
  const [month, days] = await Promise.all([
    db.$queryRaw<Array<Record<string, unknown>>>`
      SELECT coalesce(sum(cost_yuan), 0) AS cost, count(*) AS calls,
             coalesce(sum(prompt_tokens), 0) AS pin, coalesce(sum(output_tokens), 0) AS pout,
             coalesce(sum(messages_in), 0) AS msgs, coalesce(sum(items_found), 0) AS found
      FROM llm_usage
      WHERE (ts at time zone 'Asia/Shanghai') >= date_trunc('month', now() at time zone 'Asia/Shanghai')`,
    db.$queryRaw<Array<Record<string, unknown>>>`
      SELECT to_char(date_trunc('day', ts at time zone 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS d,
             count(*) AS calls,
             sum(prompt_tokens) AS pin, sum(output_tokens) AS pout, sum(cost_yuan) AS cost
      FROM llm_usage GROUP BY 1 ORDER BY 1 DESC LIMIT 14`,
  ])
  return { month: month[0] ?? {}, days }
}

/** 库大小、表数、连接数、版本。 */
export async function dbStat() {
  const rows = await db
    .$queryRaw<Array<{ size: bigint; tables: bigint; conns: bigint; version: string }>>`
      SELECT pg_database_size(current_database()) AS size,
             (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS tables,
             (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS conns,
             current_setting('server_version') AS version`
    .catch(() => [])
  return rows[0]
}

export async function tableCounts(): Promise<{
  items: number | null
  groups: number | null
  events: number | null
}> {
  const [items, groups, events] = await Promise.all([
    db.items.count().catch(() => null),
    db.groups.count().catch(() => null),
    db.events.count().catch(() => null),
  ])
  return { items, groups, events }
}

/** 失败的任务没人看就静默了，列出来至少进控制台能看到。 */
export async function failedJobs(take: number) {
  return db.task_queue
    .findMany({
      where: { state: "failed" },
      orderBy: { created_at: "desc" },
      take,
      select: { id: true, kind: true, arg: true, result: true, created_at: true },
    })
    .catch(() => [])
}

export async function recentSends(take: number) {
  return db.sends.findMany({
    orderBy: { sent_at: "desc" },
    take,
    include: { readings: { select: { title: true, url: true } } },
  })
}

/** 今天有没有成功发过读报。最近几次若被别的类型挤出窗口，概览会误报未发。 */
export async function sentToday(kind: string) {
  return db.sends.findFirst({
    where: { kind, ok: true },
    orderBy: { sent_at: "desc" },
    select: { sent_at: true },
  })
}

export async function channelTests(take: number) {
  return db.deliveries.findMany({
    where: { kind: "test" },
    orderBy: { sent_at: "desc" },
    take,
    select: { id: true, channel_id: true, ok: true, note: true, sent_at: true },
  })
}
