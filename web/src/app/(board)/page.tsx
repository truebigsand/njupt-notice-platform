import Link from "next/link"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { STATUSES, jobLabel } from "@/lib/labels"
import { jobOf } from "@/lib/tasks"
import { PER_PAGE, board } from "@/lib/queries/items"
import { list as groupList } from "@/lib/queries/groups"
import { statusTone } from "@/lib/status"
import { JobWatcher } from "@/components/job-watcher"
import { fmt, fmtMonthDay } from "@/lib/format"

export const instant = false

export const metadata = { title: "事项" }

function dueTone(due: Date | null): string {
  if (!due) return "text-muted-foreground"
  const left = due.getTime() - Date.now()
  if (left < 0) return "text-destructive"
  if (left < 72 * 3600_000) return "text-amber-700"
  return "text-muted-foreground"
}

export default async function BoardListPage(props: {
  searchParams: Promise<{ status?: string; group?: string; q?: string; sort?: string; job?: string; page?: string }>
}) {
  const sp = await props.searchParams
  const status = STATUSES.some((s) => s.key === sp.status) ? (sp.status as string) : "new"
  // 只收安全整数并夹到上限：`?page=1e400` 会变成 Infinity，拼进 OFFSET 后直接 500
  const group = Number.isSafeInteger(Number(sp.group)) ? (Number(sp.group) as number) : 0
  const q = (sp.q ?? "").trim()
  const rawPage = Number(sp.page)
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? Math.min(rawPage, 10000) : 1
  const allowed = status === "new" ? ["due", "new", "old"] : ["new", "old"]
  const sort = allowed.includes(sp.sort ?? "") ? (sp.sort as string) : allowed[0]

  const [{ rows, counts: countMap, total: filteredTotal }, groups, job] = await Promise.all([
    board({ status, group, q, sort, page }),
    groupList(),
    jobOf(sp.job),
  ])

  const total = STATUSES.reduce((sum, s) => sum + (countMap.get(s.key) ?? 0), 0)
  const pages = Math.max(1, Math.ceil(filteredTotal / PER_PAGE))
  const link = (params: Record<string, string | number>) => {
    const search = new URLSearchParams({ status, ...(group ? { group: String(group) } : {}), ...(q ? { q } : {}), sort })
    for (const [k, v] of Object.entries(params)) search.set(k, String(v))
    return `/?${search.toString()}`
  }

  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-xl font-semibold">
          事项{" "}
          <span className="text-sm font-normal text-muted-foreground">
            当前筛选 {filteredTotal} 条 · 全部 {total} 条
            {pages > 1 ? ` · 第 ${page}/${pages} 页` : ""}
          </span>
        </h1>
      </div>

      {job ? (
        <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">
          任务 #{job.id}（{jobLabel(job.kind)}）：<JobWatcher id={job.id} />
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
        {rows.length === 0 ? (
          <p className="rounded-lg border px-4 py-6 text-center text-sm text-muted-foreground">
            {page > 1 && filteredTotal > 0 ? "这一页没有内容，页码可能超范围了。" : "这个筛选下没有事项。"}
          </p>
        ) : (
          rows.map((item) => (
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

      {pages > 1 ? (
        <div className="flex items-center gap-2">
          {page > 1 ? (
            <Button render={<Link href={link({ page: page - 1 })} prefetch={false} />} variant="outline" size="sm" className="h-8">
              上一页
            </Button>
          ) : null}
          <span className="text-sm text-muted-foreground">
            第 {page} / {pages} 页
          </span>
          {page < pages ? (
            <Button render={<Link href={link({ page: page + 1 })} prefetch={false} />} variant="outline" size="sm" className="h-8">
              下一页
            </Button>
          ) : null}
        </div>
      ) : null}

      <p className="text-xs text-muted-foreground">
        看板内容公开可读；改状态、维护动作需要登录。
      </p>
    </>
  )
}
