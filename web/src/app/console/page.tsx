import { connection } from "next/server"
import Link from "next/link"

import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { db } from "@/lib/db"
import { ago, fmt, fmtClock, secondsSince } from "@/lib/format"

export const instant = false

export const metadata = { title: "概览" }

const STALE_MIN = 15

function dayOf(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(value)
}

type Row = {
  href: string
  name: string
  ok: boolean | null
  state: string
  detail: string
  at?: string
}

export default async function ConsoleOverviewPage() {
  await connection()

  const [probes, beats, gaps, newItems, pushes, tests, events] = await Promise.all([
    db.probe_status.findMany({ orderBy: [{ ok: "asc" }, { name: "asc" }] }),
    db.heartbeats.findMany({ orderBy: { id: "asc" } }),
    db.$queryRaw<Array<{ n: bigint; missing: bigint }>>`
      SELECT count(*) AS n, coalesce(sum(missing), 0) AS missing FROM gaps
      WHERE detected_at > now() - interval '24 hours'`,
    db.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM items i
      WHERE i.status = 'new'
        AND NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = i.group_id AND NOT g.enabled)`,
    db.sends.findMany({
      orderBy: { sent_at: "desc" },
      take: 5,
      include: { readings: { select: { title: true, url: true } } },
    }),
    db.channel_tests.findMany({ orderBy: { ts: "desc" }, take: 1 }),
    db.events.findMany({ orderBy: { ts: "desc" }, take: 5 }),
  ])

  // 今天有没有发过读报要单独查：下面那 5 条是给「最近推送」列表用的，
  // 当天若先发过几条别的类型，daily 会被挤出窗口，概览就会误报未发。
  const todayDaily = await db.sends.findFirst({
    where: { kind: "daily", ok: true },
    orderBy: { sent_at: "desc" },
    select: { sent_at: true },
  })

  const probeAt = probes.length
    ? probes.reduce((max, row) => (row.checked_at > max ? row.checked_at : max), probes[0].checked_at)
    : null
  const probeAge = secondsSince(probeAt)
  const probeStale = probeAge === null || probeAge > STALE_MIN * 60
  const probeBad = probes.filter((row) => !row.ok)

  const beatBad = beats.filter((row) => {
    const age = secondsSince(row.last_seen_at)
    if (row.id === 1) return age === null || age > 600 || Boolean(row.disconnected_since)
    // 定时任务每 5 分钟一轮，加上调度延迟，判异常要留出两轮以上的余量
    return (age ?? 0) > 720
  })
  const gapCount = Number(gaps[0]?.n ?? 0)

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date())
  const todayPush = todayDaily && dayOf(todayDaily.sent_at) === today ? todayDaily : null
  const lastPush = pushes[0]
  const lastTest = tests[0]

  const rows: Row[] = [
    {
      href: "/console/monitor",
      name: "探活",
      ok: probeStale ? false : probeBad.length === 0,
      state: probeStale ? "失联" : probeBad.length ? `${probeBad.length} 项异常` : "正常",
      detail: probeStale
        ? `超过 ${STALE_MIN} 分钟没有新数据`
        : probeBad.length
          ? probeBad.map((row) => row.name).join("、")
          : `${probes.length} 项全部通过`,
      at: probeAt ? `${fmt(probeAt)}（${ago(probeAge)}）` : undefined,
    },
    {
      href: "/console/pushes",
      name: "通知看板",
      ok: beatBad.length === 0,
      state: beatBad.length ? `${beatBad.length} 个组件异常` : "正常",
      detail: `近 24 小时缺口 ${gapCount} 处 · 待办 ${Number(newItems[0]?.n ?? 0)} 条`,
      at: beats[0] ? `${fmt(beats[0].last_seen_at)}（${ago(secondsSince(beats[0].last_seen_at))}）` : undefined,
    },
    {
      href: "/console/reading",
      name: "读报",
      ok: todayPush ? true : lastPush ? null : false,
      state: todayPush ? "今天已发" : lastPush ? "今天未发" : "还没有推送",
      detail: lastPush?.readings?.title ?? "每天按点抓取一篇英文报道",
      at: lastPush ? `${fmt(lastPush.sent_at)}（${ago(secondsSince(lastPush.sent_at))}）` : undefined,
    },
    {
      href: "/console/channels",
      name: "通道",
      ok: lastTest ? lastTest.ok : null,
      state: lastTest ? (lastTest.ok ? "最近一次成功" : "最近一次失败") : "没测过",
      detail: lastTest?.note ?? "邮件与 QQ 各发一条即知",
      at: lastTest ? `${fmt(lastTest.ts)}（${ago(secondsSince(lastTest.ts))}）` : undefined,
    },
  ]

  const badgeClass = (ok: boolean | null) => (ok === true ? "bg-emerald-700 text-white" : undefined)
  const badgeVariant = (ok: boolean | null) => (ok === false ? ("destructive" as const) : ("secondary" as const))

  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold">概览</h1>
        <span className="text-xs text-muted-foreground">
          当前 {fmtClock(new Date())} ·{" "}
          <Link className="underline-offset-4 hover:underline" href="/">
            看板
          </Link>
        </span>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>今日状态</CardTitle>
          <CardDescription>每行只给结论，详情在各自页面。</CardDescription>
        </CardHeader>
        <CardContent className="divide-y p-0 text-sm">
          {rows.map((row) => (
            <div key={row.name} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <span className="w-20 shrink-0 font-medium">{row.name}</span>
              <Badge variant={badgeVariant(row.ok)} className={badgeClass(row.ok)}>
                {row.state}
              </Badge>
              <span className="min-w-0 flex-1 truncate text-muted-foreground" title={row.detail}>
                {row.detail}
              </span>
              {row.at ? <span className="shrink-0 tabular-nums text-muted-foreground">{row.at}</span> : null}
              <Link className="shrink-0 text-primary underline-offset-4 hover:underline" href={row.href}>
                打开
              </Link>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>最近事件</CardTitle>
          <CardDescription>读报、登录与监测自检留下的记录，最多五条。</CardDescription>
        </CardHeader>
        <CardContent>
          {events.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有事件。</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-40">时间</TableHead>
                  <TableHead className="w-20">级别</TableHead>
                  <TableHead className="w-24">来源</TableHead>
                  <TableHead>内容</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell className="tabular-nums">{fmt(row.ts)}</TableCell>
                    <TableCell>
                      <Badge variant={row.level === "error" ? "destructive" : "secondary"}>{row.level}</Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{row.source}</TableCell>
                    <TableCell className="max-w-0 truncate text-muted-foreground" title={row.message}>
                      {row.message}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  )
}
