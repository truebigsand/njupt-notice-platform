import { connection } from "next/server"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { JobWatcher } from "@/components/job-watcher"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ago, fmt, secondsSince } from "@/lib/format"
import { beatState } from "@/lib/heartbeat"
import { jobLabel } from "@/lib/labels"
import { jobOf } from "@/lib/tasks"
import { alerts, beats, gapSummary, llmStats, recentGaps } from "@/lib/queries/console"
import { overdueCount } from "@/lib/queries/items"

import { expireOverdue, flushNow, pullHistory } from "./actions"

export const instant = false

export const metadata = { title: "通知看板" }

export default async function NoticeBoardPage(props: {
  searchParams: Promise<{ msg?: string; job?: string }>
}) {
  await connection()
  const { msg, job: jobParam } = await props.searchParams

  const [beatRows, gaps, gapRows, alertRows, overdue, llm, job] = await Promise.all([
    beats(),
    gapSummary(),
    recentGaps(5),
    alerts(3),
    overdueCount(),
    llmStats(),
    jobOf(jobParam),
  ])

  const state = new Map(beatRows.map((row) => [row.id, beatState(row)]))
  const n = (key: string) => Number(llm.month[key] ?? 0)
  const days = llm.days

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
            采集端与各定时任务的心跳，以及近 24 小时的采集缺口。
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
              {beatRows.map((row) => {
                const s = state.get(row.id) ?? { ok: false, state: "无心跳", detail: "还没有上报过" }
                return (
                  <TableRow key={row.id}>
                    <TableCell>{row.source || `#${row.id}`}</TableCell>
                    <TableCell>
                      <Badge variant={s.ok ? "secondary" : "destructive"}>{s.state}</Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{s.detail}</TableCell>
                    <TableCell className="tabular-nums">
                      {fmt(row.last_seen_at)}（{ago(secondsSince(row.last_seen_at))}）
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>

          <p className="text-sm text-muted-foreground">
            近 24 小时采集缺口 <span className="tabular-nums">{gaps.n}</span> 处（缺{" "}
            <span className="tabular-nums">{gaps.missing}</span> 条），下表是最近 5 次、不限时间。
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

          {alertRows.length > 0 ? (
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
                  {alertRows.map((row) => (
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
              已过截止时间但仍为待办：<span className="tabular-nums">{overdue}</span> 条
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
