import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { JobWatcher } from "@/components/job-watcher"
import { requireUser } from "@/lib/guard"
import { noticeDb } from "@/lib/db"
import { fmt } from "@/lib/format"
import { jobOf } from "@/lib/notice"

import { expireOverdue, flushNow, pullHistory } from "../actions"

export const instant = false

export default async function MaintainPage(props: {
  searchParams: Promise<{ msg?: string; job?: string }>
}) {
  await requireUser()
  const { msg, job: jobParam } = await props.searchParams

  const [overdue, month, days, job] = await Promise.all([
    noticeDb.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM items
      WHERE NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = items.group_id AND NOT g.enabled)
        AND status = 'new' AND due_at < now()`,
    noticeDb.$queryRaw<Array<Record<string, unknown>>>`
      SELECT coalesce(sum(cost_yuan), 0) AS cost, count(*) AS calls,
             coalesce(sum(prompt_tokens), 0) AS pin, coalesce(sum(output_tokens), 0) AS pout,
             coalesce(sum(messages_in), 0) AS msgs, coalesce(sum(items_found), 0) AS found
      FROM llm_usage WHERE ts >= date_trunc('month', now())`,
    noticeDb.$queryRaw<Array<Record<string, unknown>>>`
      SELECT date_trunc('day', ts)::date AS d, count(*) AS calls,
             sum(prompt_tokens) AS pin, sum(output_tokens) AS pout, sum(cost_yuan) AS cost
      FROM llm_usage GROUP BY 1 ORDER BY 1 DESC LIMIT 14`,
    jobOf(jobParam),
  ])

  const m = month[0] ?? {}
  const n = (key: string) => Number(m[key] ?? 0)

  return (
    <>
      <h1 className="text-xl font-semibold">维护</h1>
      {msg ? <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">{msg}</div> : null}
      {job ? (
        <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">
          任务 #{job.id}（{job.kind}）：<JobWatcher id={job.id} />
        </div>
      ) : null}

      <div className="space-y-3">
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm">
            <span>{Number(overdue[0]?.n ?? 0)} 条已过截止时间但仍为待办</span>
            <form action={expireOverdue}>
              <Button type="submit" variant="outline">
                全部标记为已过期
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm">
            <span>让采集端立刻处理已缓存的群消息，不必等到批处理周期</span>
            <form action={flushNow}>
              <Button type="submit">立即处理</Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="py-4 text-sm">
            <form action={pullHistory} className="flex flex-wrap items-center gap-2">
              <span>重新分析白名单群最近的历史消息，用于补齐停机期间的通知</span>
              <Input name="days" defaultValue="3" className="h-8 w-16" />
              <span>天内</span>
              <Button type="submit" variant="outline">
                分析
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>模型消耗（本月）</CardTitle>
          <CardDescription>按调用时间统计，金额单位元。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <dl className="grid grid-cols-[max-content_1fr_max-content_1fr] gap-x-6 gap-y-1">
            <dt className="text-muted-foreground">费用</dt>
            <dd>¥{n("cost").toFixed(4)}</dd>
            <dt className="text-muted-foreground">调用次数</dt>
            <dd>{n("calls")}</dd>
            <dt className="text-muted-foreground">输入 / 输出 tokens</dt>
            <dd>
              {n("pin")} / {n("pout")}
            </dd>
            <dt className="text-muted-foreground">处理消息 / 抽出事项</dt>
            <dd>
              {n("msgs")} / {n("found")}
            </dd>
          </dl>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>日期</TableHead>
                <TableHead>调用</TableHead>
                <TableHead>输入</TableHead>
                <TableHead>输出</TableHead>
                <TableHead>费用</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {days.map((row) => (
                <TableRow key={String(row.d)}>
                  <TableCell className="whitespace-nowrap">{fmt(new Date(String(row.d)))}</TableCell>
                  <TableCell>{Number(row.calls ?? 0)}</TableCell>
                  <TableCell>{Number(row.pin ?? 0)}</TableCell>
                  <TableCell>{Number(row.pout ?? 0)}</TableCell>
                  <TableCell>¥{Number(row.cost ?? 0).toFixed(4)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">服务心跳、采集缺口与运行事件在控制台的「监测」页。</p>
    </>
  )
}
