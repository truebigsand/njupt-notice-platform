import { connection } from "next/server"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { JobWatcher } from "@/components/job-watcher"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { db } from "@/lib/db"
import { ago, fmt, secondsSince } from "@/lib/format"
import { jobLabel, jobOf } from "@/lib/notice"

import { expireOverdue, flushNow, pullHistory } from "./actions"

export const instant = false

export const metadata = { title: "通知记录" }

export default async function NoticeBoardPage(props: {
  searchParams: Promise<{ msg?: string; job?: string }>
}) {
  await connection()
  const { msg, job: jobParam } = await props.searchParams

  const [beats, gapSummary, gapRows, alerts, newItems, overdue, month, days, job] = await Promise.all([
    db.heartbeat.findMany({ orderBy: { id: "asc" } }),
    db.$queryRaw<Array<{ n: bigint; missing: bigint }>>`
      SELECT count(*) AS n, coalesce(sum(missing), 0) AS missing FROM collector_gaps
      WHERE detected_at > now() - interval '24 hours'`,
    db.gaps.findMany({ orderBy: { detected_at: "desc" }, take: 5 }),
    db.events.findMany({
      where: { level: { in: ["warn", "error"] } },
      orderBy: { ts: "desc" },
      take: 3,
    }),
    db.items.count({ where: { status: "new" } }),
    db.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM notice_items
      WHERE NOT EXISTS (SELECT 1 FROM notice_groups g WHERE g.id = notice_items.group_id AND NOT g.enabled)
        AND status = 'new' AND due_at < now()`,
    db.$queryRaw<Array<Record<string, unknown>>>`
      SELECT coalesce(sum(cost_yuan), 0) AS cost, count(*) AS calls,
             coalesce(sum(prompt_tokens), 0) AS pin, coalesce(sum(output_tokens), 0) AS pout,
             coalesce(sum(messages_in), 0) AS msgs, coalesce(sum(items_found), 0) AS found
      FROM llm_usage WHERE ts >= date_trunc('month', now())`,
    db.$queryRaw<Array<Record<string, unknown>>>`
      SELECT to_char(date_trunc('day', ts)::date, 'YYYY-MM-DD') AS d, count(*) AS calls,
             sum(prompt_tokens) AS pin, sum(output_tokens) AS pout, sum(cost_yuan) AS cost
      FROM llm_usage GROUP BY 1 ORDER BY 1 DESC LIMIT 14`,
    jobOf(jobParam),
  ])

  const beatRows = beats.map((row) => {
    const age = secondsSince(row.last_seen_at)
    if (row.id === 1) {
      if (age === null || age > 600) {
        return { ...row, ok: false, state: "心跳停止", detail: age === null ? "没有心跳记录" : `最近心跳距今 ${Math.floor(age / 60)} 分钟` }
      }
      if (row.disconnected_since) {
        const down = Math.floor((secondsSince(row.disconnected_since) ?? 0) / 60)
        return { ...row, ok: false, state: "QQ 未连接", detail: `已断开 ${down} 分钟，期间群消息不会采集` }
      }
      return { ...row, ok: true, state: "正常", detail: "已连上 QQ" }
    }
    const ok = (age ?? 0) <= 360
    return { ...row, ok, state: ok ? "正常" : "停滞", detail: age === null ? "无心跳记录" : `距今 ${Math.floor(age / 60)} 分钟` }
  })

  const m = month[0] ?? {}
  const n = (key: string) => Number(m[key] ?? 0)

  return (
    <>
      <h1 className="text-xl font-semibold">通知看板</h1>
      {msg ? <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">{msg}</div> : null}
      {job ? (
        <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">
          任务 #{job.id}（{jobLabel(job.kind)}）：<JobWatcher id={job.id} />
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>运行状态</CardTitle>
          <CardDescription>
            采集端与通知调度的心跳，以及近 24 小时的采集缺口。待办 {newItems} 条。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-40">组件</TableHead>
                <TableHead className="w-24">状态</TableHead>
                <TableHead>说明</TableHead>
                <TableHead className="w-44">最近心跳</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {beatRows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>{row.source || `#${row.id}`}</TableCell>
                  <TableCell>
                    <Badge variant={row.ok ? "secondary" : "destructive"}>{row.state}</Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{row.detail}</TableCell>
                  <TableCell className="tabular-nums">
                    {fmt(row.last_seen_at)}（{ago(secondsSince(row.last_seen_at))}）
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <p className="text-sm text-muted-foreground">
            近 24 小时采集缺口 <span className="tabular-nums">{Number(gapSummary[0]?.n ?? 0)}</span> 处（缺{" "}
            <span className="tabular-nums">{Number(gapSummary[0]?.missing ?? 0)}</span> 条），下表是最近 5 次、不限时间。
          </p>

          {gapRows.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-44">发现时间</TableHead>
                  <TableHead className="w-40">群</TableHead>
                  <TableHead className="w-20">缺失</TableHead>
                  <TableHead>说明</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {gapRows.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell className="tabular-nums">{fmt(row.detected_at)}</TableCell>
                    <TableCell>{String(row.group_id)}</TableCell>
                    <TableCell className="tabular-nums">{row.missing}</TableCell>
                    <TableCell className="text-muted-foreground">{row.note}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}

          {alerts.length > 0 ? (
            <div className="space-y-1.5">
              <h3 className="text-sm font-medium">最近告警</h3>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-44">时间</TableHead>
                    <TableHead className="w-20">级别</TableHead>
                    <TableHead>内容</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {alerts.map((row) => (
                    <TableRow key={String(row.id)}>
                      <TableCell className="tabular-nums">{fmt(row.ts)}</TableCell>
                      <TableCell>{row.level}</TableCell>
                      <TableCell className="text-muted-foreground">{row.message}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>维护动作</CardTitle>
          <CardDescription>点了立刻下发；长任务在页面顶部就地显示执行结果。</CardDescription>
        </CardHeader>
        <CardContent className="divide-y p-0 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <span>
              已过截止时间但仍为待办：<span className="tabular-nums">{Number(overdue[0]?.n ?? 0)}</span> 条
            </span>
            <form action={expireOverdue}>
              <Button type="submit" variant="outline" size="sm">
                全部标记为已过期
              </Button>
            </form>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <span>让采集端立刻处理已缓存的群消息，不必等到批处理周期</span>
            <form action={flushNow}>
              <Button type="submit" size="sm">
                立即处理
              </Button>
            </form>
          </div>

          <div className="px-4 py-3">
            <form action={pullHistory} className="flex flex-wrap items-center gap-2">
              <span className="mr-auto">重新分析白名单群最近的历史消息，用于补齐停机期间的通知</span>
              <Input name="days" defaultValue="3" className="h-8 w-14 text-center tabular-nums" />
              <span className="text-muted-foreground">天内</span>
              <Button type="submit" variant="outline" size="sm">
                分析
              </Button>
            </form>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>模型消耗（本月）</CardTitle>
          <CardDescription>按调用时间统计，金额单位元。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <dl className="grid grid-cols-[max-content_1fr_max-content_1fr] gap-x-6 gap-y-1">
            <dt className="text-muted-foreground">费用</dt>
            <dd className="tabular-nums">¥{n("cost").toFixed(4)}</dd>
            <dt className="text-muted-foreground">调用次数</dt>
            <dd className="tabular-nums">{n("calls")}</dd>
            <dt className="text-muted-foreground">输入 / 输出 tokens</dt>
            <dd className="tabular-nums">
              {n("pin")} / {n("pout")}
            </dd>
            <dt className="text-muted-foreground">处理消息 / 抽出事项</dt>
            <dd className="tabular-nums">
              {n("msgs")} / {n("found")}
            </dd>
          </dl>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-40">日期</TableHead>
                <TableHead className="w-24 text-right">调用</TableHead>
                <TableHead className="w-28 text-right">输入</TableHead>
                <TableHead className="w-28 text-right">输出</TableHead>
                <TableHead className="w-28 text-right">费用</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {days.map((row) => (
                <TableRow key={String(row.d)}>
                  <TableCell className="tabular-nums">{String(row.d)}</TableCell>
                  <TableCell className="text-right tabular-nums">{Number(row.calls ?? 0)}</TableCell>
                  <TableCell className="text-right tabular-nums">{Number(row.pin ?? 0)}</TableCell>
                  <TableCell className="text-right tabular-nums">{Number(row.pout ?? 0)}</TableCell>
                  <TableCell className="text-right tabular-nums">¥{Number(row.cost ?? 0).toFixed(4)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  )
}
