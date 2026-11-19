import { connection } from "next/server"
import { readFileSync } from "node:fs"
import path from "node:path"
import Link from "next/link"

import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ago, fmt, secondsSince } from "@/lib/format"
import { dbStat, failedJobs, probes, tableCounts } from "@/lib/queries/console"

export const instant = false

export const metadata = { title: "监测" }

const STALE_MIN = 15

type BackupEntry = { file: string; bytes: number; at: string }

/** 备份状态由宿主脚本写进 status.json（整库导出本身不在挂载目录里，只有元信息）。
 *
 * share/ 里只放本项目的东西，整集群 dump 留在父目录给 root 看，
 * 所以这里读的是元信息而不是去 stat all-*.sql.gz。
 */
function latestClusterDump(dir: string): { name: string; at: Date } | null {
  try {
    const status = JSON.parse(readFileSync(path.join(dir, "status.json"), "utf8")) as {
      cluster?: BackupEntry
    }
    const cluster = status.cluster
    if (!cluster?.at) return null
    const at = new Date(cluster.at)
    return Number.isNaN(at.getTime()) ? null : { name: cluster.file || "all", at }
  } catch {
    return null
  }
}

const hours = (at: Date | null) => (at ? Math.round((Date.now() - at.getTime()) / 3_600_000) : null)
function humanSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.round(bytes / 1024)} KB`
}

export default async function MonitorPage() {
  await connection()

  const [probeRows, stat, counts, failed] = await Promise.all([
    probes(),
    dbStat(),
    tableCounts(),
    failedJobs(5),
  ])

  const { items: itemCount, groups: groupCount, events: eventCount } = counts

  const checkedAt = probeRows.length
    ? probeRows.reduce((max, row) => (row.checked_at > max ? row.checked_at : max), probeRows[0].checked_at)
    : null
  const probeAge = secondsSince(checkedAt)
  const stale = probeAge === null || probeAge > STALE_MIN * 60
  const bad = probeRows.filter((row) => !row.ok)

  // 全库导出由宿主主库的每日任务产生
  const logicalDir = process.env.DB_BACKUP_DIR || "/backup"
  const dump = latestClusterDump(logicalDir)

  const copies = [
    { name: "全库导出", at: dump?.at ?? null, warn: 36, hint: "整库导出，保留 7 天，另存一台" },
  ]

  const dbRows = [
    {
      name: "njupt",
      stat,
      extra: [
        itemCount !== null ? `${itemCount} 条事项` : "",
        groupCount !== null ? `${groupCount} 个群` : "",
        eventCount !== null ? `${eventCount} 条事件` : "",
      ]
        .filter(Boolean)
        .join(" · "),
    },
  ]

  return (
    <>
      <h1 className="text-xl font-semibold">监测</h1>

      <Card>
        <CardHeader>
          <CardTitle>探活总览</CardTitle>
          <CardDescription>
            集群里的探活任务每两分钟跑一轮，超过 {STALE_MIN} 分钟没有新结果视为失联。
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
                <Badge className="bg-emerald-700 text-white">全部正常</Badge>
              )}
              <span>
                共 {probeRows.length} 项 · 最近上报 {fmt(checkedAt)}（{ago(probeAge)}）
              </span>
            </div>
            {stale ? (
              <p className="text-destructive">
                超过 {STALE_MIN} 分钟没有新的探活数据，上面是 {fmt(checkedAt)} 的旧结果，不代表此刻状态。
                查任务用 <code className="rounded bg-muted px-1 py-0.5 text-xs">kubectl -n njupt get cronjob njupt-jobs</code>
            ，单次日志用 <code className="rounded bg-muted px-1 py-0.5 text-xs">kubectl -n njupt logs job/&lt;名字&gt;</code>。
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
                <TableHead className="w-20">状态</TableHead>
                <TableHead>说明</TableHead>
                <TableHead className="w-44">最近上报</TableHead>
                <TableHead className="w-44">故障起点</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {probeRows.map((row) => (
                <TableRow key={row.name}>
                  <TableCell>{row.name}</TableCell>
                  <TableCell>
                    <Badge variant={row.ok ? "default" : "destructive"} className={row.ok ? "bg-emerald-700 text-white" : undefined}>
                      {row.ok ? "正常" : "故障"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{row.note}</TableCell>
                  <TableCell className="tabular-nums">{fmt(row.checked_at)}</TableCell>
                  <TableCell className="tabular-nums">{row.ok || !row.since ? "—" : fmt(row.since)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>数据库</CardTitle>
          <CardDescription>
            单库 njupt；大小按当前库统计，连接数是当前会话数。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-44">库</TableHead>
                <TableHead className="w-28 text-right">大小</TableHead>
                <TableHead className="w-24 text-right">表数</TableHead>
                <TableHead className="w-28 text-right">连接数</TableHead>
                <TableHead>内容</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {dbRows.map((row) => (
                <TableRow key={row.name}>
                  <TableCell className="font-mono text-xs">{row.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.stat ? humanSize(Number(row.stat.size)) : "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.stat ? Number(row.stat.tables) : "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.stat ? Number(row.stat.conns) : "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{row.extra || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="mt-2 text-xs text-muted-foreground">
            PostgreSQL {stat?.version ?? "—"}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>备份副本</CardTitle>
          <CardDescription>只看本项目：宿主主库的每日整库导出。</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-32">副本</TableHead>
                <TableHead className="w-44">最近一份</TableHead>
                <TableHead>说明</TableHead>
                <TableHead className="w-32">距今</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {copies.map((row) => {
                const ageH = hours(row.at)
                const warn = ageH !== null && ageH > row.warn
                return (
                  <TableRow key={row.name}>
                    <TableCell>{row.name}</TableCell>
                    <TableCell className="tabular-nums">{row.at ? fmt(row.at) : "还没有"}</TableCell>
                    <TableCell className="text-muted-foreground">{row.hint}</TableCell>
                    <TableCell className={warn ? "tabular-nums text-destructive" : "tabular-nums"}>
                      {ageH !== null ? (ageH >= 48 ? `${Math.floor(ageH / 24)} 天` : `${ageH} 小时`) : "—"}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {failed.length ? (
        <Card>
          <CardHeader>
            <CardTitle>失败的任务</CardTitle>
            <CardDescription>最近 5 条执行失败的任务。同一条反复失败时，先查通道与来源数据。</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-16">编号</TableHead>
                  <TableHead className="w-32">类型</TableHead>
                  <TableHead className="w-40">提交时间</TableHead>
                  <TableHead>原因</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {failed.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell className="tabular-nums">
                      <Link href={`/job/${row.id}`} className="underline underline-offset-4">
                        #{String(row.id)}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {row.kind}
                      {row.arg ? ` ${row.arg}` : ""}
                    </TableCell>
                    <TableCell className="tabular-nums">{fmt(row.created_at)}</TableCell>
                    <TableCell className="text-muted-foreground">{row.result || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </>
  )
}
