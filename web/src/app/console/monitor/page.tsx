import { connection } from "next/server"

import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { db } from "@/lib/db"
import { ago, fmt, secondsSince } from "@/lib/format"

export const instant = false

const STALE_MIN = 15

export default async function MonitorPage() {
  await connection()
  const probes = await db.monitor_status.findMany({ orderBy: [{ ok: "asc" }, { name: "asc" }] })

  const checkedAt = probes.length ? probes.reduce((max, row) => (row.checked_at > max ? row.checked_at : max), probes[0].checked_at) : null
  const probeAge = secondsSince(checkedAt)
  const stale = probeAge === null || probeAge > STALE_MIN * 60
  const bad = probes.filter((row) => !row.ok)

  return (
    <>
      <h1 className="text-xl font-semibold">监测</h1>

      <Card>
        <CardHeader>
          <CardTitle>探活总览</CardTitle>
          <CardDescription>
            数据由 core 上的探活脚本每两分钟上报一次，超过 {STALE_MIN} 分钟没上报视为失联。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-3">
              {stale ? (
                <Badge variant="destructive">探活端失联</Badge>
              ) : bad.length > 0 ? (
                <Badge variant="destructive">{bad.length} 项异常</Badge>
              ) : (
                <Badge className="bg-emerald-600 text-white">全部正常</Badge>
              )}
              <span>
                共 {probes.length} 项 · 最近上报 {fmt(checkedAt)}（{ago(probeAge)}）
              </span>
            </div>
            {stale ? (
              <p className="text-destructive">
                超过 {STALE_MIN} 分钟没有新的探活数据，上面是 {fmt(checkedAt)} 的旧结果，不代表此刻状态。
                在 core 上查 systemctl status njupt-watchdog.timer、journalctl -u njupt-watchdog -n 30。
              </p>
            ) : bad.length > 0 ? (
              <p className="text-destructive">
                当前失败：{bad.map((row) => `${row.name}（${row.note || "无说明"}）`).join("、")}
              </p>
            ) : null}
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>目标</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>说明</TableHead>
                <TableHead>最近上报</TableHead>
                <TableHead>故障起点</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {probes.map((row) => (
                <TableRow key={row.name}>
                  <TableCell>{row.name}</TableCell>
                  <TableCell>
                    <Badge variant={row.ok ? "secondary" : "destructive"}>{row.ok ? "正常" : "故障"}</Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{row.note}</TableCell>
                  <TableCell className="whitespace-nowrap">{fmt(row.checked_at)}</TableCell>
                  <TableCell className="whitespace-nowrap">{row.ok || !row.since ? "—" : fmt(row.since)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

    </>
  )
}