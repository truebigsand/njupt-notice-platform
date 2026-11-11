import { connection } from "next/server"
import { readdirSync, statSync } from "node:fs"
import path from "node:path"
import Link from "next/link"

import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { db } from "@/lib/db"
import { ago, fmt, secondsSince } from "@/lib/format"

export const instant = false

export const metadata = { title: "监测" }

const STALE_MIN = 15

function newestMatching(dir: string, pattern: RegExp): { name: string; at: Date } | null {
  try {
    const matched = readdirSync(dir).filter((name) => pattern.test(name) && !name.endsWith(".sha256"))
    if (!matched.length) return null
    return matched
      .map((name) => ({ name, at: statSync(path.join(dir, name)).mtime }))
      .sort((a, b) => b.at.getTime() - a.at.getTime())[0]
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

  const [probes, dbStat, counts, failedJobs] = await Promise.all([
    db.monitor_status.findMany({ orderBy: [{ ok: "asc" }, { name: "asc" }] }),
    db
      .$queryRaw<Array<{ size: bigint; tables: bigint; conns: bigint; version: string }>>`
        SELECT pg_database_size(current_database()) AS size,
               (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS tables,
               (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS conns,
               current_setting('server_version') AS version`
      .catch(() => []),
    Promise.all([
      db.items.count().catch(() => null),
      db.groups.count().catch(() => null),
      db.events.count().catch(() => null),
    ]),
    // 失败的任务没人看就静默了：这里列出来，至少进控制台能看到
    db.jobs
      .findMany({
        where: { state: "failed" },
        orderBy: { created_at: "desc" },
        take: 5,
        select: { id: true, kind: true, arg: true, result: true, created_at: true },
      })
      .catch(() => []),
  ])

  const [itemCount, groupCount, eventCount] = counts

  const checkedAt = probes.length ? probes.reduce((max, row) => (row.checked_at > max ? row.checked_at : max), probes[0].checked_at) : null
  const probeAge = secondsSince(checkedAt)
  const stale = probeAge === null || probeAge > STALE_MIN * 60
  const bad = probes.filter((row) => !row.ok)

  // 全库导出由宿主主库的每日任务产生
  const logicalDir = process.env.DB_BACKUP_DIR || "/backup"
  const dump = newestMatching(logicalDir, /^all-.*\.sql\.gz$/)

  const copies = [
    { name: "全库导出", at: dump?.at ?? null, warn: 36, hint: "pg_dumpall，保留 7 天，另存一台" },
  ]

  const dbRows = [
    {
      name: "njupt",
      stat: dbStat[0],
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
            数据由采集端主机上的探活脚本每两分钟上报一次，超过 {STALE_MIN} 分钟没上报视为失联。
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
                共 {probes.length} 项 · 最近上报 {fmt(checkedAt)}（{ago(probeAge)}）
              </span>
            </div>
            {stale ? (
              <p className="text-destructive">
                超过 {STALE_MIN} 分钟没有新的探活数据，上面是 {fmt(checkedAt)} 的旧结果，不代表此刻状态。
                在采集端主机上执行 <code className="rounded bg-muted px-1 py-0.5 text-xs">systemctl status njupt-watchdog.timer</code>
            ，看日志用 <code className="rounded bg-muted px-1 py-0.5 text-xs">journalctl -u njupt-watchdog -n 30</code>。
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
              {probes.map((row) => (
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
            单库 njupt；大小按当前库统计，连接数是此刻连在这个库上的会话数。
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
            PostgreSQL {dbStat[0]?.version ?? "—"}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>备份副本</CardTitle>
          <CardDescription>只看本项目：宿主主库的每日全量导出，与控制台自己的配置自备份。</CardDescription>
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

      {failedJobs.length ? (
        <Card>
          <CardHeader>
            <CardTitle>失败的任务</CardTitle>
            <CardDescription>最近 5 条执行失败的任务。同一条持续失败说明对端通道或数据有问题。</CardDescription>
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
                {failedJobs.map((row) => (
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
