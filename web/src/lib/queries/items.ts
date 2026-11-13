/** 事项的读模型。列表、计数、日历、详情都从这里取，页面不再写 SQL。
 *
 * 可见性（停用群不进列表）由 items_visible 视图保证，这里不再重复该条件。
 * 动态 WHERE 用字符串 + 参数数组拼：Prisma.sql 片段在 Next 打包分块后会退化成
 * jsonb 绑定参数（WHERE $1 / ORDER BY $2），这条路径不依赖它。
 */

import { db } from "@/lib/db"

export const PER_PAGE = 50

export type BoardItem = {
  id: bigint
  title: string
  detail: string
  status: string
  group_id: bigint
  group_name: string
  sender_name: string
  due_at: Date | null
  created_at: Date
}

export type BoardFilters = {
  status: string
  group: number
  q: string
  sort: string
  page: number
}

export type CalendarRow = {
  id: bigint
  title: string
  due_at: Date
  group_name: string
  status: string
}

function whereOf(f: BoardFilters): { sql: string; params: unknown[] } {
  const conds = ["i.status = $1"]
  const params: unknown[] = [f.status]
  if (f.group) {
    params.push(f.group)
    conds.push(`i.group_id = $${params.length}`)
  }
  if (f.q) {
    // 搜索词里的 % 和 _ 是 LIKE 的通配符，不转义的话搜「100%」会匹配到一切
    params.push(`%${f.q.replace(/[\\%_]/g, "\\$&")}%`)
    const n = params.length
    conds.push(`(i.title ILIKE $${n} ESCAPE '\\' OR i.detail ILIKE $${n} ESCAPE '\\' OR i.snapshot ILIKE $${n} ESCAPE '\\')`)
  }
  return { sql: conds.join(" AND "), params }
}

/** 只有待办按截止时间排；其他状态按入库时间，选「最早入库」时反过来。方向是固定白名单。 */
function orderOf(sort: string): string {
  if (sort === "old") return "i.created_at ASC"
  if (sort === "new") return "i.created_at DESC"
  return "i.due_at ASC NULLS LAST, i.created_at DESC"
}

/** 看板列表：一页数据 + 各状态的全局计数 + 当前筛选的总数。 */
export async function board(f: BoardFilters): Promise<{
  rows: BoardItem[]
  counts: Map<string, number>
  total: number
}> {
  const { sql, params } = whereOf(f)
  const order = orderOf(f.sort)
  const offset = (f.page - 1) * PER_PAGE
  const [rows, counts, filtered] = await Promise.all([
    db.$queryRawUnsafe<BoardItem[]>(
      `SELECT i.id, i.title, i.detail, i.status, i.group_id, i.group_name, i.sender_name, i.due_at, i.created_at
       FROM items_visible i WHERE ${sql} ORDER BY ${order}, i.id DESC
       LIMIT ${PER_PAGE} OFFSET ${offset}`,
      ...params,
    ),
    statusCounts(),
    db.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*) AS n FROM items_visible i WHERE ${sql}`,
      ...params,
    ),
  ])
  return { rows, counts, total: Number(filtered[0]?.n ?? 0) }
}

export async function statusCounts(): Promise<Map<string, number>> {
  const rows = await db.$queryRaw<Array<{ status: string; n: bigint }>>`
    SELECT i.status, count(*) AS n FROM items_visible i GROUP BY i.status`
  return new Map(rows.map((row) => [row.status, Number(row.n)]))
}

export async function calendar(): Promise<CalendarRow[]> {
  return db.$queryRaw<CalendarRow[]>`
    SELECT i.id, i.title, i.due_at, i.group_name, i.status FROM items_visible i
    WHERE i.due_at IS NOT NULL AND i.status IN ('new', 'expired')
    ORDER BY i.due_at`
}

/** 详情页要的四块：事项本体、其它来源、附件、推送记录。 */
export async function detail(id: bigint) {
  const [item, sources, files, pushes] = await Promise.all([
    db.items.findUnique({ where: { id } }),
    // 只取页面用得到的列：snapshot 是整条消息原文，附件正文是 bytea
    db.item_sources.findMany({
      where: { item_id: id },
      orderBy: { message_time: "asc" },
      select: { id: true, group_id: true, group_name: true, sender_name: true, message_time: true, message_id: true },
    }),
    db.item_files.findMany({
      where: { item_id: id },
      orderBy: { id: "asc" },
      select: { id: true, name: true, size: true, summary: true },
    }),
    db.deliveries.findMany({
      where: { item_id: id },
      orderBy: { sent_at: "desc" },
      select: { id: true, family: true, channel_id: true, kind: true, ok: true, sent_at: true },
    }),
  ])
  return { item, sources, files, pushes }
}

/** 待办数（不含停用群），控制台概览用。 */
export async function pendingCount(): Promise<number> {
  const rows = await db.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS n FROM items_visible i WHERE i.status = 'new'`
  return Number(rows[0]?.n ?? 0)
}

/** 已过截止时间但仍为待办（不含停用群）。看板清理按钮与提示共用这一个口径。 */
export async function overdueCount(): Promise<number> {
  const rows = await db.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS n FROM items_visible i WHERE i.status = 'new' AND i.due_at < now()`
  return Number(rows[0]?.n ?? 0)
}

/** 把已过截止的待办标为过期，返回改动条数。条件与 overdueCount 完全一致。 */
export async function expireOverdue(): Promise<number> {
  return db.$executeRaw`
    UPDATE items SET status = 'expired', updated_at = now()
    WHERE status = 'new' AND due_at < now()
      AND id IN (SELECT id FROM items_visible)`
}
