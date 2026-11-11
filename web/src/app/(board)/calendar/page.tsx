import Link from "next/link"

import { Badge } from "@/components/ui/badge"
import { db } from "@/lib/db"
import { fmtClock } from "@/lib/format"

export const instant = false

export const metadata = { title: "日历" }

type Row = { id: bigint; title: string; due_at: Date; group_name: string; status: string }

const WEEK = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
const DAY_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" })

function dayKey(date: Date): string {
  return DAY_FMT.format(date)
}

/** 当天正午（北京时间）取星期，避开午夜换算把日子挪一天。 */
function weekdayOf(key: string): string {
  return WEEK[(new Date(`${key}T12:00:00+08:00`).getUTCDay() + 6) % 7]
}

export default async function CalendarPage() {
  const rows = await db.$queryRaw<Row[]>`
    SELECT i.id, i.title, i.due_at, i.group_name, i.status FROM notice_items i
    WHERE NOT EXISTS (SELECT 1 FROM notice_groups g WHERE g.id = i.group_id AND NOT g.enabled)
      AND i.due_at IS NOT NULL AND i.status IN ('new', 'expired')
    ORDER BY i.due_at`

  const days = new Map<string, Row[]>()
  for (const row of rows) {
    const key = dayKey(row.due_at)
    const list = days.get(key) ?? []
    list.push(row)
    days.set(key, list)
  }

  const todayKey = dayKey(new Date())
  const todayMs = new Date(`${todayKey}T00:00:00+08:00`).getTime()

  return (
    <>
      <h1 className="text-xl font-semibold">截止日历</h1>
      <p className="text-sm text-muted-foreground">只列还没处理完（待办、已过期）且有截止时间的事项。</p>

      <div className="space-y-4">
        {days.size === 0 ? (
          <p className="rounded-lg border px-4 py-6 text-center text-sm text-muted-foreground">没有带截止时间的事项。</p>
        ) : (
          [...days.entries()].map(([key, list]) => {
            const dayMs = new Date(`${key}T00:00:00+08:00`).getTime()
            const delta = Math.round((dayMs - todayMs) / 86_400_000)
            const weekday = weekdayOf(key)
            const rel = delta === 0 ? "今天" : delta === 1 ? "明天" : delta > 0 ? `${delta} 天后` : `已过 ${-delta} 天`
            return (
              <section key={key} className="space-y-2">
                <div className="flex items-baseline gap-2">
                  <h2 className="text-sm font-medium">
                    {key} {weekday}
                  </h2>
                  <span className={delta < 0 ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{rel}</span>
                </div>
                <ul className="space-y-1.5">
                  {list.map((row) => (
                    <li key={String(row.id)} className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
                      <span className="shrink-0 text-xs text-muted-foreground">{fmtClock(row.due_at)}</span>
                      <Link className="min-w-0 flex-1 truncate text-primary hover:underline" href={`/item/${row.id}`}>
                        {row.title}
                      </Link>
                      {row.status === "expired" ? <Badge variant="destructive">已过期</Badge> : null}
                      <span className="shrink-0 text-xs text-muted-foreground">{row.group_name}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })
        )}
      </div>
    </>
  )
}
