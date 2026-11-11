import Link from "next/link"
import { notFound } from "next/navigation"
import { connection } from "next/server"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { auth } from "@/auth"
import { JobWatcher } from "@/components/job-watcher"
import { db } from "@/lib/db"
import { fmt } from "@/lib/format"
import { STATUSES, channelLabel, jobLabel, jobOf, pushKindLabel } from "@/lib/notice"
import { statusButtonTone, statusTone } from "@/lib/status"

import { reanalyze, setStatus } from "../../actions"

export const instant = false

export const metadata = { title: "事项详情" }

export default async function ItemPage(props: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ job?: string }>
}) {
  const { id } = await props.params
  const { job: jobParam } = await props.searchParams
  if (!/^\d+$/.test(id)) notFound()
  const itemId = BigInt(id)
  await connection() // 会话要读 cookie，先声明动态，别让预渲染去碰随机数

  const [item, sources, files, pushes, job, session] = await Promise.all([
    db.items.findUnique({ where: { id: itemId } }),
    // 只取页面用得到的列：snapshot 是整条消息原文，附件正文是 bytea
    db.item_sources.findMany({
      where: { item_id: itemId },
      orderBy: { message_time: "asc" },
      select: { id: true, group_id: true, group_name: true, sender_name: true, message_time: true, message_id: true },
    }),
    db.item_files.findMany({
      where: { item_id: itemId },
      orderBy: { id: "asc" },
      select: { id: true, name: true, size: true, summary: true },
    }),
    db.pushes.findMany({
      where: { item_id: itemId },
      orderBy: { sent_at: "desc" },
      select: { id: true, channel: true, kind: true, ok: true, sent_at: true },
    }),
    jobOf(jobParam),
    auth(),
  ])

  if (!item) notFound()
  const canWrite = Boolean(session?.user)
  const others = sources.filter((s) => s.message_id !== item.message_id)

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-muted-foreground">
            <Link className="hover:underline" href="/">
              ← 返回事项列表
            </Link>
          </p>
          <h1 className="mt-1 text-lg font-semibold">{item.title}</h1>
        </div>
        {canWrite ? (
          <form action={reanalyze}>
            <input type="hidden" name="item_id" value={String(itemId)} />
            <Button type="submit" variant="outline" size="sm">
              重新分析
            </Button>
          </form>
        ) : null}
      </div>

      {job ? (
        <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">
          任务 #{job.id}（{jobLabel(job.kind)}）：<JobWatcher id={job.id} />
        </div>
      ) : null}

      {canWrite ? (
        <div className="flex flex-wrap gap-2">
          {STATUSES.filter((s) => s.key !== item.status).map((s) => (
            <form key={s.key} action={setStatus}>
              <input type="hidden" name="item_id" value={String(itemId)} />
              <input type="hidden" name="status" value={s.key} />
              <Button type="submit" variant="outline" size="sm" className={statusButtonTone(s.key)}>
                标为{s.label}
              </Button>
            </form>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">登录后才能修改状态与重新分析。</p>
      )}

      <Card>
        <CardContent className="pt-4">
          <dl className="grid grid-cols-[5.5rem_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">标题</dt>
            <dd>{item.title}</dd>
            <dt className="text-muted-foreground">主题词</dt>
            <dd>{item.topic || "—"}</dd>
            <dt className="text-muted-foreground">状态</dt>
            <dd>
              <Badge variant="outline" className={statusTone(item.status)}>{STATUSES.find((s) => s.key === item.status)?.label ?? item.status}</Badge>
            </dd>
            <dt className="text-muted-foreground">截止时间</dt>
            <dd>{fmt(item.due_at)}</dd>
            <dt className="text-muted-foreground">提交方式</dt>
            <dd>{item.submit_method || "—"}</dd>
            <dt className="text-muted-foreground">来源群</dt>
            <dd>
              {item.group_name || String(item.group_id)}（{String(item.group_id)}）
            </dd>
            <dt className="text-muted-foreground">发送者</dt>
            <dd>{item.sender_name || "—"}</dd>
            <dt className="text-muted-foreground">消息时间</dt>
            <dd>{fmt(item.message_time)}</dd>
            <dt className="text-muted-foreground">抽取说明</dt>
            <dd>{item.detail || "—"}</dd>
            {/* 置信度与指纹是内部判重用的，只在登录后显示；看板本身公开 */}
            {canWrite ? (
              <>
                <dt className="text-muted-foreground">置信度</dt>
                <dd>{item.confidence ?? "—"}</dd>
                <dt className="text-muted-foreground">指纹</dt>
                <dd className="break-all text-xs">{item.fingerprint}</dd>
              </>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      {others.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>其它来源（{others.length}）</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>群</TableHead>
                  <TableHead>发送者</TableHead>
                  <TableHead>消息时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {others.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell>{row.group_name || String(row.group_id)}</TableCell>
                    <TableCell>{row.sender_name}</TableCell>
                    <TableCell className="whitespace-nowrap">{fmt(row.message_time)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      {canWrite ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>附件（{files.length}）</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {files.length === 0 ? (
                <p className="text-muted-foreground">无附件。</p>
              ) : (
                <ul className="space-y-1">
                  {files.map((file) => (
                    <li key={String(file.id)} className="flex items-center justify-between gap-3">
                      <a className="text-primary hover:underline" href={`/attachment/${file.id}`}>
                        {file.name}
                      </a>
                      <span className="text-xs text-muted-foreground">
                        {Math.round(file.size / 1024)} KB · {file.summary}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>原文</CardTitle>
            </CardHeader>
            <CardContent>
              <pre className="whitespace-pre-wrap break-words text-sm">{item.snapshot}</pre>
            </CardContent>
          </Card>
        </>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>推送记录（{pushes.length}）</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead>
                <TableHead>渠道</TableHead>
                <TableHead>类型</TableHead>
                <TableHead>结果</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pushes.map((row) => (
                <TableRow key={String(row.id)}>
                  <TableCell className="whitespace-nowrap">{fmt(row.sent_at)}</TableCell>
                  <TableCell>{channelLabel(row.channel)}</TableCell>
                  <TableCell>{pushKindLabel(row.kind)}</TableCell>
                  <TableCell>
                    <Badge variant={row.ok ? "secondary" : "destructive"}>
                      {row.ok ? "成功" : "失败"}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  )
}
