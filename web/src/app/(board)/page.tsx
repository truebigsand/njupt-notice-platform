import Link from "next/link"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { STATUSES, jobOf } from "@/lib/notice"
import { statusTone } from "@/lib/status"
import { JobWatcher } from "@/components/job-watcher"
import { db } from "@/lib/db"
import { fmt, fmtMonthDay, secondsSince } from "@/lib/format"
import { Prisma } from "@/generated/prisma"

export const instant = false

type Item = {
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

function dueTone(due: Date | null): string {
  if (!due) return "text-muted-foreground"
  const left = due.getTime() - Date.now()
  if (left < 0) return "text-destructive"
  if (left < 72 * 3600_000) return "text-amber-600"
  return "text-muted-foreground"
}

export default async function BoardListPage(props: {
  searchParams: Promise<{ status?: string; group?: string; q?: string; sort?: string; job?: string }>
}) {
  const sp = await props.searchParams
  const status = STATUSES.some((s) => s.key === sp.status) ? (sp.status as string) : "new"
  const group = Number(sp.group ?? 0) || 0
  const q = (sp.q ?? "").trim()
  // 只有待办按截止时间排；其他状态按入库时间，选「最早入库」时反过来
  const sort = status === "new" ? (sp.sort ?? "due") : sp.sort === "old" ? "old" : "new"

  const where = [Prisma.sql`NOT EXISTS (SELECT 1 FROM notice_groups g WHERE g.id = i.group_id AND NOT g.enabled)`, Prisma.sql`i.status = ${status}`]
  if (group) where.push(Prisma.sql`i.group_id = ${group}`)
  if (q) {
    const like = `%${q}%`
    where.push(Prisma.sql`(i.title ILIKE ${like} OR i.detail ILIKE ${like} OR i.snapshot ILIKE ${like})`)
  }
  const order =
    sort === "old"
      ? Prisma.sql`i.created_at ASC`
      : sort === "new"
        ? Prisma.sql`i.created_at DESC`
        : Prisma.sql`i.due_at ASC NULLS LAST, i.created_at DESC`

  const [items, groups, counts, job, latest] = await Promise.all([
    db.$queryRaw<Item[]>`
      SELECT i.id, i.title, i.detail, i.status, i.group_id, i.group_name, i.sender_name, i.due_at, i.created_at
      FROM notice_items i WHERE ${Prisma.join(where, " AND ")} ORDER BY ${order}, i.id DESC LIMIT 500`,
    db.groups.findMany({ orderBy: [{ enabled: "desc" }, { id: "asc" }], select: { id: true, name: true } }),
    db.$queryRaw<Array<{ status: string; n: bigint }>>`
      SELECT i.status, count(*) AS n FROM notice_items i
      WHERE NOT EXISTS (SELECT 1 FROM notice_groups g WHERE g.id = i.group_id AND NOT g.enabled) GROUP BY i.status`,
    jobOf(sp.job),
    db.$queryRaw<Array<{ at: Date | null }>>`SELECT max(created_at) AS at FROM notice_items`,
  ])

  const countMap = new Map(counts.map((row) => [row.status, Number(row.n)]))
  const total = STATUSES.reduce((sum, s) => sum + (countMap.get(s.key) ?? 0), 0)
  const link = (params: Record<string, string | number>) => {
    const search = new URLSearchParams({ status, ...(group ? { group: String(group) } : {}), ...(q ? { q } : {}), sort })
    for (const [k, v] of Object.entries(params)) search.set(k, String(v))
    return `/?${search.toString()}`
  }

  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-xl font-semibold">
          事项 <span className="text-sm font-normal text-muted-foreground">{items.length} 条 · 共 {total} 条</span>
        </h1>
      </div>

      {job ? (
        <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">
          任务 #{job.id}（{job.kind}）：<JobWatcher id={job.id} />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {STATUSES.map((s) => (
          <Button
            key={s.key}
            render={<Link href={link({ status: s.key })} prefetch={false} />}
            variant={s.key === status ? "default" : "outline"}
            size="sm"
            className="tabular-nums"
          >
            {s.label} {countMap.get(s.key) ?? 0}
          </Button>
        ))}
      </div>

      <form className="flex flex-wrap items-center gap-2" action="/">
        <input type="hidden" name="status" value={status} />
        <Input name="q" defaultValue={q} placeholder="搜索标题 / 说明 / 原文" className="h-8 min-w-56 flex-1" />
        <select
          name="group"
          defaultValue={String(group)}
          className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <option value="0">全部群</option>
          {groups.map((g) => (
            <option key={String(g.id)} value={String(g.id)}>
              {g.name || String(g.id)}
            </option>
          ))}
        </select>
        <select
          name="sort"
          defaultValue={sort}
          className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {status === "new" ? <option value="due">按截止时间</option> : null}
          <option value="new">最新入库</option>
          <option value="old">最早入库</option>
        </select>
        <Button type="submit" size="sm" className="h-8">
          筛选
        </Button>
        {q || group || status !== "new" ? (
          <Button render={<Link href="/" />} variant="ghost" size="sm" className="h-8">
            清空
          </Button>
        ) : null}
      </form>

      <div className="space-y-3">
        {items.length === 0 ? (
          <p className="rounded-lg border px-4 py-6 text-center text-sm text-muted-foreground">这个筛选下没有事项。</p>
        ) : (
          items.map((item) => (
            <article key={String(item.id)} className="space-y-2 rounded-lg border bg-card px-4 py-3.5">
              <Link href={`/item/${item.id}`} prefetch={false} className="block text-base leading-snug font-medium text-primary hover:underline">
                {item.title}
              </Link>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] leading-normal text-muted-foreground">
                <Badge variant="outline" className={statusTone(item.status)}>{STATUSES.find((s) => s.key === item.status)?.label ?? item.status}</Badge>
                {item.due_at ? (
                  <span className={dueTone(item.due_at)}>截止 {fmt(item.due_at)}</span>
                ) : (
                  <span>无截止时间</span>
                )}
                <span>
                  {item.group_name || String(item.group_id)}
                  {item.sender_name ? ` · ${item.sender_name}` : ""}
                </span>
                <span>{fmtMonthDay(item.created_at)} 入库</span>
              </div>
              {item.detail ? <p className="text-[15px] leading-normal text-foreground/85">{item.detail}</p> : null}
            </article>
          ))
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        看板内容公开可读；改状态、维护动作需要登录。最近一次入库 {secondsSince(latest[0]?.at ?? undefined) ?? "—"} 秒前。
      </p>
    </>
  )
}