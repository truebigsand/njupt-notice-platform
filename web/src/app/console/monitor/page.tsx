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

function backupStatus() {
  const base = process.env.BACKUP_DIR || "/opt/njupt/backup"
  try {
    const files = readdirSync(base).filter((name) => !name.endsWith(".sha256"))
    const newest = (pattern: RegExp) => {
      const matched = files.filter((name) => pattern.test(name))
      if (!matched.length) return null
      const best = matched
        .map((name) => ({ name, at: statSync(path.join(base, name)).mtime }))
        .sort((a, b) => b.at.getTime() - a.at.getTime())[0]
      return { ...best, ageDays: Math.floor((Date.now() - best.at.getTime()) / 86_400_000) }
    }
    return {
      dir: base,
      config: newest(/^config-.*\.tar\.gz$/),
      dump: newest(/^pg-njupt.*\.dump$/),
      error: null as string | null,
    }
  } catch (err) {
    return { dir: base, config: null, dump: null, error: err instanceof Error ? err.message : String(err) }
  }
}

export default async function MonitorPage() {
  await connection()
  const [probes, beats, gapSummary, gapRows, alerts, newItems] = await Promise.all([
    db.monitor_status.findMany({ orderBy: [{ ok: "asc" }, { name: "asc" }] }),
    noticeDb.heartbeat.findMany({ orderBy: { id: "asc" } }),
    noticeDb.$queryRaw<Array<{ n: bigint; missing: bigint }>>`
      SELECT count(*) AS n, coalesce(sum(missing), 0) AS missing FROM gaps
      WHERE detected_at > now() - interval '24 hours'`,
    noticeDb.gaps.findMany({ orderBy: { detected_at: "desc" }, take: 5 }),
    noticeDb.events.findMany({
      where: { level: { in: ["warn", "error"] } },
      orderBy: { ts: "desc" },
      take: 3,
    }),
    noticeDb.items.count({ where: { status: "new" } }),
  ]).catch(() => [[], [], null, [], [], 0] as const)

  const checkedAt = probes.length ? probes.reduce((max, row) => (row.checked_at > max ? row.checked_at : max), probes[0].checked_at) : null
  const probeAge = secondsSince(checkedAt)
  const stale = probeAge === null || probeAge > STALE_MIN * 60
  const bad = probes.filter((row) => !row.ok)
  const backup = backupStatus()

  const beatRows = beats.map((row) => {
    const age = secondsSince(row.last_seen_at)
    if (row.id === 1) {
      if (age === null || age > 600) {
        return { ...row, ok: false, state: "心跳停止", detail: age === null ? "没有心跳记录" : `最近心跳距今 ${Math.floor(age / 60)} 分钟` }
      }
      if (row.disconnected_since) {
        return { ...row, ok: false, state: "QQ 未连接", detail: `已断开 ${Math.floor((secondsSince(row.disconnected_since) ?? 0) / 60)} 分钟，期间群消息不会采集` }
      }
      return { ...row, ok: true, state: "正常", detail: "已连上 QQ" }
    }
    const ok = (age ?? 0) <= 360
    return { ...row, ok, state: ok ? "正常" : "停滞", detail: age === null ? "无心跳记录" : `距今 ${Math.floor(age / 60)} 分钟` }
  })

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

      <Card>
        <CardHeader>
          <CardTitle>通知平台</CardTitle>
          <CardDescription>采集端与通知调度的心跳、待办数量、近 24 小时采集缺口与最近告警。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>组件</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>说明</TableHead>
                <TableHead>最近心跳</TableHead>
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
                  <TableCell className="whitespace-nowrap">{fmt(row.last_seen_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <p className="text-muted-foreground">
            待办事项 {newItems} 条 · 近 24 小时采集缺口 {Number(gapSummary?.[0]?.n ?? 0)} 处（缺 {Number(gapSummary?.[0]?.missing ?? 0)} 条）
          </p>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>发现时间</TableHead>
                <TableHead>群</TableHead>
                <TableHead>缺失</TableHead>
                <TableHead>说明</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {gapRows.map((row) => (
                <TableRow key={String(row.id)}>
                  <TableCell className="whitespace-nowrap">{fmt(row.detected_at)}</TableCell>
                  <TableCell>{String(row.group_id)}</TableCell>
                  <TableCell>{row.missing}</TableCell>
                  <TableCell className="text-muted-foreground">{row.note}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <div>
            <h3 className="mb-2 font-medium">最近告警</h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>时间</TableHead>
                  <TableHead>级别</TableHead>
                  <TableHead>内容</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {alerts.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell className="whitespace-nowrap">{fmt(row.ts)}</TableCell>
                    <TableCell>{row.level}</TableCell>
                    <TableCell className="text-muted-foreground">{row.message}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>备份</CardTitle>
          <CardDescription>备份靠手动脚本，没有定时任务，这一栏长期不动说明一直没做备份。</CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          {backup.error ? (
            <p className="text-destructive">目录不存在：{backup.dir}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>类别</TableHead>
                  <TableHead>最近一份</TableHead>
                  <TableHead>时间</TableHead>
                  <TableHead>距今</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell>配置归档</TableCell>
                  <TableCell>{backup.config?.name ?? "没有"}</TableCell>
                  <TableCell>{fmt(backup.config?.at ?? null)}</TableCell>
                  <TableCell className={backup.config && backup.config.ageDays > 30 ? "text-destructive" : ""}>
                    {backup.config ? `${backup.config.ageDays} 天` : "—"}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>数据库导出</TableCell>
                  <TableCell>{backup.dump?.name ?? "没有"}</TableCell>
                  <TableCell>{fmt(backup.dump?.at ?? null)}</TableCell>
                  <TableCell className={backup.dump && backup.dump.ageDays > 30 ? "text-destructive" : ""}>
                    {backup.dump ? `${backup.dump.ageDays} 天` : "—"}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  )
}
