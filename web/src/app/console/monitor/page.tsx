import { connection } from "next/server"
import { readdirSync, statSync } from "node:fs"
import path from "node:path"

import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { db, noticeDb } from "@/lib/db"
import { ago, fmt, secondsSince } from "@/lib/format"

export const instant = false

const STALE_MIN = 15

function newestUnder(dir: string, depth = 3): { name: string; at: Date } | null {
  try {
    let best: { name: string; at: Date } | null = null
    const walk = (current: string, level: number) => {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name)
        if (entry.isDirectory()) {
          if (level < depth) walk(full, level + 1)
          continue
        }
        const at = statSync(full).mtime
        if (!best || at > best.at) best = { name: entry.name, at }
      }
    }
    walk(dir, 0)
    return best
  } catch {
    return null
  }
}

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

  const [probes, consoleStat, noticeStat, counts] = await Promise.all([
    db.monitor_status.findMany({ orderBy: [{ ok: "asc" }, { name: "asc" }] }),
    db
      .$queryRaw<Array<{ size: bigint; tables: bigint; conns: bigint; version: string }>>`
        SELECT pg_database_size(current_database()) AS size,
               (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS tables,
               (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS conns,
               current_setting('server_version') AS version`
      .catch(() => []),
    noticeDb
      .$queryRaw<Array<{ size: bigint; tables: bigint; conns: bigint }>>`
        SELECT pg_database_size(current_database()) AS size,
               (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS tables,
               (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS conns`
      .catch(() => []),
    Promise.all([
      noticeDb.items.count().catch(() => null),
      noticeDb.groups.count().catch(() => null),
      db.events.count().catch(() => null),
    ]),
  ])

  const [itemCount, groupCount, eventCount] = counts

  const checkedAt = probes.length ? probes.reduce((max, row) => (row.checked_at > max ? row.checked_at : max), probes[0].checked_at) : null
  const probeAge = secondsSince(checkedAt)
  const stale = probeAge === null || probeAge > STALE_MIN * 60
  const bad = probes.filter((row) => !row.ok)

  // 只看 njupt 自己的两套备份：逻辑/配置归档在老目录，物理 base 与 WAL 归档在另一块盘
  const logicalDir = process.env.DB_BACKUP_DIR || "/opt/njupt/backup"
  const physicalDir = process.env.DB_PHYSICAL_DIR || "/var/lib/k3s-data/pg-ops/encrypted/njupt-v2"
  const wal = newestUnder(path.join(physicalDir, "archive"), 1)
  const base = newestUnder(path.join(physicalDir, "base"), 4)
  const config = newestMatching(logicalDir, /^config-.*\.tar\.gz$/)
  const dump = newestMatching(logicalDir, /^pg-njupt.*\.dump$/)

  const copies = [
    { name: "WAL 归档", at: wal?.at ?? null, warn: 24, unit: "小时", hint: "物理增量，加密落盘" },
    { name: "基础备份", at: base?.at ?? null, warn: 72, unit: "小时", hint: "物理全量" },
    { name: "配置归档", at: config?.at ?? null, warn: 720, unit: "小时", hint: "站点配置打包" },
    { name: "逻辑导出", at: dump?.at ?? null, warn: 720, unit: "小时", hint: "pg_dump，尚未启用" },
  ]

  const dbRows = [
    { name: "njupt_console", stat: consoleStat[0], extra: eventCount !== null ? `${eventCount} 条事件` : "" },
    { name: "njupt_notice", stat: noticeStat[0], extra: itemCount !== null ? `${itemCount} 条事项 · ${groupCount} 个群` : "" },
  ]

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
                    <Badge variant={row.ok ? "default" : "destructive"} className={row.ok ? "bg-emerald-600 text-white" : undefined}>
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
            两个库都在同一实例上，大小按当前库统计；连接数是此刻连在这个库上的会话数。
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
            PostgreSQL {consoleStat[0]?.version ?? "—"}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>备份副本</CardTitle>
          <CardDescription>只列本项目的两套副本：物理备份（基础 + WAL）与配置归档。</CardDescription>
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
    </>
  )
}
