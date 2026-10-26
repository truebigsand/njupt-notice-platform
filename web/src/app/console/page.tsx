import { connection } from "next/server"
import Link from "next/link"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { editable } from "@/lib/config"
import { db, noticeDb } from "@/lib/db"
import { ago, fmt, fmtClock, fmtMonthDay, secondsSince } from "@/lib/format"

export const instant = false

export default async function ConsoleOverviewPage() {
  await connection()
  const [tests, pushes, newItems] = await Promise.all([
    db.channel_tests.findMany({ orderBy: { ts: "desc" }, take: 4 }),
    db.reading_pushes.findMany({
      orderBy: { sent_at: "desc" },
      take: 4,
      include: { readings: true },
    }),
    noticeDb.items.count({ where: { status: "new" } }).catch(() => null),
  ])

  const conf = editable()
  const sendAt = conf["reading.send_at"] || "18:30"
  const lastPush = pushes[0]
  const lastTest = tests[0]

  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold">概览</h1>
        <span className="text-xs text-muted-foreground">
          <Link className="hover:underline" href="/">
            看板
          </Link>
          {" · "}
          待办 {newItems === null ? "—（读不到通知库）" : `${newItems} 条`}
          {" · "}
          读报每天 {sendAt}
        </span>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>读报</CardTitle>
            <CardDescription>
              {lastPush
                ? `最近一次推送 ${fmt(lastPush.sent_at)}（${ago(secondsSince(lastPush.sent_at))}）`
                : "还没有推送记录"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-1.5 text-sm">
            {pushes.length === 0 ? (
              <p className="text-muted-foreground">每天按点抓取一篇英文报道并发到邮箱。</p>
            ) : (
              pushes.map((item) => (
                <div key={String(item.id)} className="flex items-baseline gap-2">
                  <span className="shrink-0 tabular-nums text-muted-foreground">{fmtMonthDay(item.sent_at)} {fmtClock(item.sent_at)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {item.readings ? (
                      <a className="hover:underline" href={item.readings.url} target="_blank" rel="noreferrer">
                        {item.readings.title || item.readings.url}
                      </a>
                    ) : (
                      "（已删除）"
                    )}
                  </span>
                  {item.ok ? null : <Badge variant="destructive">失败</Badge>}
                </div>
              ))
            )}
            <div className="pt-1">
              <Button render={<Link href="/console/reading" />} variant="outline" size="sm">
                打开读报
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>通道</CardTitle>
            <CardDescription>
              {lastTest
                ? `最近测试 ${fmt(lastTest.ts)}（${lastTest.channel} · ${lastTest.ok ? "成功" : "失败"}）`
                : "还没有测试记录"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-1.5 text-sm">
            <div className="flex justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">邮件</span>
              <span className="truncate text-right">
                {conf["channels.smtp_host"]
                  ? `${conf["channels.smtp_user"]} → ${conf["channels.smtp_to"] || conf["channels.smtp_user"]}`
                  : "未配置"}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">QQ</span>
              <span className="truncate text-right">
                {conf["channels.qq_url"]
                  ? `${conf["channels.qq_url"]}（收件 ${conf["channels.qq_default_uin"] || "未设"}）`
                  : "未配置"}
              </span>
            </div>
            <div className="pt-1">
              <Button render={<Link href="/console/channels" />} variant="outline" size="sm">
                打开通道
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>最近通道测试</CardTitle>
          <CardDescription>点一下立刻发出并留一条记录，不等任何定时任务。</CardDescription>
        </CardHeader>
        <CardContent>
          {tests.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有测试记录。</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-40">时间</TableHead>
                  <TableHead className="w-20">通道</TableHead>
                  <TableHead className="w-20">结果</TableHead>
                  <TableHead>说明</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tests.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell className="tabular-nums">{fmt(row.ts)}</TableCell>
                    <TableCell>{row.channel}</TableCell>
                    <TableCell>
                      <Badge variant={row.ok ? "secondary" : "destructive"}>{row.ok ? "成功" : "失败"}</Badge>
                    </TableCell>
                    <TableCell className="max-w-0 truncate text-muted-foreground" title={row.note}>
                      {row.note}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">
        服务心跳、采集缺口与运行事件在
        <Link className="mx-1 underline-offset-4 hover:underline" href="/console/monitor">
          监测
        </Link>
        页；事项本身在看板里改。
      </p>
    </>
  )
}
