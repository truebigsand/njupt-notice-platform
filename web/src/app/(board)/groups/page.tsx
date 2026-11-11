import { connection } from "next/server"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { auth } from "@/auth"
import { JobWatcher } from "@/components/job-watcher"
import { db } from "@/lib/db"
import { fmt } from "@/lib/format"
import { jobLabel, jobOf } from "@/lib/notice"

import { addGroup, syncGroup, toggleGroup } from "../actions"

export const instant = false

export const metadata = { title: "群白名单" }

export default async function GroupsPage(props: {
  searchParams: Promise<{ msg?: string; job?: string }>
}) {
  const { msg, job: jobParam } = await props.searchParams
  await connection() // 会话要读 cookie，先声明动态，别让预渲染去碰随机数
  const [groups, counts, job, session] = await Promise.all([
    db.groups.findMany({ orderBy: [{ enabled: "desc" }, { id: "asc" }] }),
    db.$queryRaw<Array<{ group_id: bigint; n: bigint }>>`
      SELECT group_id, count(*) AS n FROM notice_items GROUP BY group_id`,
    jobOf(jobParam),
    auth(),
  ])

  const countMap = new Map(counts.map((row) => [String(row.group_id), Number(row.n)]))
  const canWrite = Boolean(session?.user)

  return (
    <>
      <h1 className="text-xl font-semibold">群白名单</h1>
      {msg ? <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">{msg}</div> : null}
      {job ? (
        <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">
          任务 #{job.id}（{jobLabel(job.kind)}）：<JobWatcher id={job.id} />
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>已经收录的群</CardTitle>
          <CardDescription>停用的群，它的事项不进列表；重新启用即恢复。</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>群号</TableHead>
                <TableHead className="w-[34%]">群名</TableHead>
                <TableHead className="text-right">人数</TableHead>
                <TableHead className="text-right">事项</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>加入时间</TableHead>
                {canWrite ? <TableHead className="text-right">操作</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((g) => (
                <TableRow key={String(g.id)}>
                  <TableCell className="whitespace-nowrap">{String(g.id)}</TableCell>
                  <TableCell className="max-w-0 truncate" title={g.name}>{g.name || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{g.members ?? "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{countMap.get(String(g.id)) ?? 0}</TableCell>
                  <TableCell>
                    <Badge variant={g.enabled ? "secondary" : "outline"}>{g.enabled ? "启用" : "停用"}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{fmt(g.added_at)}</TableCell>
                  {canWrite ? (
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <form action={syncGroup}>
                          <input type="hidden" name="gid" value={String(g.id)} />
                          <Button type="submit" variant="ghost" size="sm">
                            同步信息
                          </Button>
                        </form>
                        <form action={toggleGroup}>
                          <input type="hidden" name="gid" value={String(g.id)} />
                          <Button type="submit" variant="outline" size="sm">
                            {g.enabled ? "停用" : "启用"}
                          </Button>
                        </form>
                      </div>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {canWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>加入新群</CardTitle>
            <CardDescription>只填群号，群名与人数当场向协议端取回。</CardDescription>
          </CardHeader>
          <CardContent>
            <form action={addGroup} className="flex flex-wrap items-end gap-2">
              <div className="space-y-1.5">
                <Input name="gid" placeholder="群号" inputMode="numeric" className="w-40" required />
              </div>
              <div className="space-y-1.5">
                <Input name="note" placeholder="备注（可留空）" className="w-64" />
              </div>
              <Button type="submit">加入</Button>
            </form>
          </CardContent>
        </Card>
      ) : (
        <p className="text-xs text-muted-foreground">登录后才能加入群、同步信息或启停。</p>
      )}
    </>
  )
}
