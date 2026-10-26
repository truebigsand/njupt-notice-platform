import { connection } from "next/server"
import Link from "next/link"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { editable } from "@/lib/config"
import { db, noticeDb } from "@/lib/db"
import { fmt, fmtClock, secondsSince } from "@/lib/format"

export const instant = false

export default async function ConsoleOverviewPage() {
  await connection()
  const [tests, pushes, newItems] = await Promise.all([
    db.channel_tests.findMany({ orderBy: { ts: "desc" }, take: 3 }),
    db.reading_pushes.findMany({
      orderBy: { sent_at: "desc" },
      take: 3,
      include: { readings: true },
    }),
    noticeDb.items.count({ where: { status: "new" } }).catch(() => null),
  ])

  const conf = editable()
  const sendAt = conf["reading.send_at"] || "18:30"

  return (
    <>
      <h1 className="text-xl font-semibold">概览</h1>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>入口</CardTitle>
            <CardDescription>只放“改一次就不动”的配置与基础测试。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">看板</span>
              <Link className="text-primary hover:underline" href="/">
                站内首页
              </Link>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">待办事项</span>
              <span>{newItems === null ? "读不到通知库" : `${newItems} 条`}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">读报发送时刻</span>
              <span>{sendAt}</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>最近读报推送</CardTitle>
            <CardDescription>按点抓取并推送的最近三条。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {pushes.length === 0 ? (
              <p className="text-muted-foreground">还没有记录。</p>
            ) : (
              pushes.map((item) => (
                <div key={String(item.id)} className="flex items-baseline justify-between gap-3">
                  <span className="truncate">{item.readings?.title ?? "（已删除）"}</span>
                  <span className={item.ok ? "shrink-0 text-muted-foreground" : "shrink-0 text-destructive"}>
                    {fmtClock(item.sent_at)}
                  </span>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>最近通道测试</CardTitle>
          <CardDescription>通道测试会立刻发出消息，并留一条记录。</CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          {tests.length === 0 ? (
            <p className="text-muted-foreground">还没有测试记录。</p>
          ) : (
            <table className="w-full text-left">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-1 font-normal">时间</th>
                  <th className="py-1 font-normal">通道</th>
                  <th className="py-1 font-normal">结果</th>
                  <th className="py-1 font-normal">说明</th>
                </tr>
              </thead>
              <tbody>
                {tests.map((row) => (
                  <tr key={String(row.id)} className="border-t">
                    <td className="py-1.5 whitespace-nowrap">{fmt(row.ts)}</td>
                    <td className="py-1.5">{row.channel}</td>
                    <td className={row.ok ? "py-1.5 text-emerald-600" : "py-1.5 text-destructive"}>
                      {row.ok ? "成功" : "失败"}
                    </td>
                    <td className="py-1.5 text-muted-foreground">{row.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">
        服务心跳、采集缺口与运行事件在「监测」页；业务数据在事项看板里改。
        {pushes[0] ? ` 最近一次读报在 ${secondsSince(pushes[0].sent_at) ?? "—"} 秒前。` : ""}
      </p>
    </>
  )
}
