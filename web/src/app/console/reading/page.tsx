import { connection } from "next/server"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ReadingPreview } from "@/components/reading-preview"
import { editable, ready } from "@/lib/config"
import { db } from "@/lib/db"
import { fmt } from "@/lib/format"
import { pushKindLabel } from "@/lib/notice"

import { saveReading, sendReadingNow, sendReadingUrl } from "./actions"

export const instant = false

export const metadata = { title: "读报" }

export default async function ReadingPage(props: { searchParams: Promise<{ msg?: string }> }) {
  await connection()
  const { msg } = await props.searchParams
  await ready(true)
  const conf = editable()
  const pushes = await db.sends.findMany({
    orderBy: { sent_at: "desc" },
    take: 12,
    include: { readings: { select: { title: true, url: true } } },
  })

  return (
    <>
      <h1 className="text-xl font-semibold">读报</h1>
      {msg ? <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm break-words">{msg}</div> : null}

      <Card>
        <CardHeader>
          <CardTitle>推送设置</CardTitle>
          <CardDescription>每天到点自动抓取一篇并发出；失败每 10 分钟重试，当天到 23:55 仍未发出会发一封告警邮件。</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={saveReading} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="send_at">发送时刻</Label>
                <Input id="send_at" name="send_at" defaultValue={conf["reading.send_at"] || "18:30"} placeholder="18:30" />
                <p className="text-xs text-muted-foreground">24 小时制，Asia/Shanghai</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sections">板块</Label>
                <Input
                  id="sections"
                  name="sections"
                  defaultValue={conf["reading.sections"] || "culture, opinion"}
                  placeholder="culture, opinion"
                />
                <p className="text-xs text-muted-foreground">逗号分隔，按顺序优先</p>
              </div>
            </div>
            <Button type="submit">保存</Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>立即测试</CardTitle>
          <CardDescription>预览只挑不写，正文直接显示在下面；立即发送会真实发出邮件并记一条推送记录。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <form action={sendReadingNow}>
              <Button type="submit">立即发送一篇</Button>
            </form>
            <span className="text-xs text-muted-foreground">会真实发出邮件，并记一条推送记录</span>
          </div>
          <ReadingPreview />
          <form action={sendReadingUrl} className="flex flex-wrap items-end gap-2">
            <div className="min-w-64 flex-1 space-y-1.5">
              <Label htmlFor="url">按链接发送</Label>
              <Input id="url" name="url" placeholder="https://www.chinadaily.com.cn/a/…" />
            </div>
            <Button type="submit" variant="outline">抓取并发送</Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>最近推送</CardTitle>
        </CardHeader>
        <CardContent>
          {pushes.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有记录。</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>时间</TableHead>
                  <TableHead>类型</TableHead>
                  <TableHead>结果</TableHead>
                  <TableHead>文章</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pushes.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell className="whitespace-nowrap">{fmt(row.sent_at)}</TableCell>
                    <TableCell className="text-muted-foreground">{pushKindLabel(row.kind)}</TableCell>
                    <TableCell>
                      <Badge variant={row.ok ? "secondary" : "destructive"}>{row.ok ? "成功" : "失败"}</Badge>
                    </TableCell>
                    <TableCell>
                      {row.readings ? (
                        <a className="text-primary hover:underline" href={row.readings.url} target="_blank" rel="noreferrer">
                          {row.readings.title || row.readings.url}
                        </a>
                      ) : (
                        <span className="block max-w-80 truncate text-muted-foreground" title={row.note}>{row.note || "—"}</span>
                      )}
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
