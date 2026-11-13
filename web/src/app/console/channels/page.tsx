import Link from "next/link"
import { connection } from "next/server"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { loadItems, type Item } from "@/lib/channels/store"
import { DEFS, TYPES } from "@/lib/channels/types"
import { db } from "@/lib/db"
import { fmt } from "@/lib/format"

import { addChannel, deleteChannel, moveChannel, saveChannel, testChannel } from "./actions"

export const instant = false

export const metadata = { title: "通知通道" }

const SELECT = "h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"

function recipient(item: Item): string {
  const c = item.config
  if (item.type === "smtp") return c.to || c.user || "—"
  if (item.type === "qqbot") return c.openid ? `…${c.openid.slice(-6)}` : "未绑定"
  return c.default_uin || "—"
}

export default async function ChannelsPage(props: { searchParams: Promise<{ msg?: string; edit?: string }> }) {
  await connection()
  const { msg, edit } = await props.searchParams
  const items = await loadItems()
  const tests = await db.channel_tests.findMany({ orderBy: { ts: "desc" }, take: 8 })
  const labelOf = (id: string) => {
    const item = items.find((entry) => entry.id === id)
    if (item) return `${DEFS[item.type].label} · ${item.name}`
    // 列表化之前的记录里存的是族名
    return { qq: "QQ", mail: "邮件" }[id] ?? id
  }
  const editing = edit ? items.find((entry) => entry.id === edit) : undefined
  const adding = edit === "new"

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">通知通道</h1>
        <Button render={<Link href="/console/channels?edit=new" />} variant="outline">
          添加通道
        </Button>
      </div>
      {msg ? <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">{msg}</div> : null}

      <Card>
        <CardHeader>
          <CardTitle>通道</CardTitle>
          <CardDescription>
            发送时同族里「总是发」的全部发；一条都没发成才轮到「兜底」。内容渲染与发送由各通道自己完成。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有通道，先添加一条。</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-40">类型</TableHead>
                  <TableHead>名称</TableHead>
                  <TableHead className="w-28">状态</TableHead>
                  <TableHead className="w-24">模式</TableHead>
                  <TableHead className="w-40">收件</TableHead>
                  <TableHead className="w-56">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item, index) => (
                  <TableRow key={item.id}>
                    <TableCell className="whitespace-nowrap">{DEFS[item.type].label}</TableCell>
                    <TableCell className="max-w-0 truncate" title={item.id}>
                      {item.name}
                    </TableCell>
                    <TableCell>
                      <Badge variant={item.enabled ? "secondary" : "outline"}>{item.enabled ? "启用" : "停用"}</Badge>
                    </TableCell>
                    <TableCell>{item.mode === "fallback" ? "兜底" : "总是发"}</TableCell>
                    <TableCell className="max-w-0 truncate text-muted-foreground" title={recipient(item)}>
                      {recipient(item)}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <Button render={<Link href={`/console/channels?edit=${item.id}`} />} size="sm" variant="outline">
                          编辑
                        </Button>
                        <form action={moveChannel}>
                          <input type="hidden" name="id" value={item.id} />
                          <input type="hidden" name="delta" value="-1" />
                          <Button type="submit" size="sm" variant="ghost" disabled={index === 0} aria-label="上移">
                            ↑
                          </Button>
                        </form>
                        <form action={moveChannel}>
                          <input type="hidden" name="id" value={item.id} />
                          <input type="hidden" name="delta" value="1" />
                          <Button type="submit" size="sm" variant="ghost" disabled={index === items.length - 1} aria-label="下移">
                            ↓
                          </Button>
                        </form>
                        <form action={deleteChannel}>
                          <input type="hidden" name="id" value={item.id} />
                          <Button type="submit" size="sm" variant="destructive">
                            删除
                          </Button>
                        </form>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>发送测试</CardTitle>
          <CardDescription>点一下立刻发出，结果当场回显并入库，不等任何定时任务。</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={testChannel} className="flex flex-wrap items-end gap-2">
            <div className="w-64 space-y-1.5">
              <Label htmlFor="which">通道</Label>
              <select id="which" name="which" className={SELECT} defaultValue="all">
                <option value="all">全部启用的通道</option>
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {DEFS[item.type].label} · {item.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-64 flex-1 space-y-1.5">
              <Label htmlFor="text">自定义正文（可留空）</Label>
              <Input id="text" name="text" placeholder="留空则用默认正文" />
            </div>
            <Button type="submit" variant="outline">
              发送
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>测试记录</CardTitle>
        </CardHeader>
        <CardContent>
          {tests.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有记录。</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-40">时间</TableHead>
                  <TableHead className="w-56">通道</TableHead>
                  <TableHead className="w-20">结果</TableHead>
                  <TableHead>说明</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tests.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell className="whitespace-nowrap">{fmt(row.ts)}</TableCell>
                    <TableCell className="max-w-0 truncate" title={row.channel}>
                      {labelOf(row.channel)}
                    </TableCell>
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

      {adding || editing ? (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 md:py-16">
          <div className="w-full max-w-3xl space-y-4 rounded-xl border bg-background p-6 shadow-lg">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-medium">{adding ? "添加通道" : `编辑 · ${editing?.name ?? ""}`}</h2>
              <Button render={<Link href="/console/channels" />} size="sm" variant="ghost">
                关闭
              </Button>
            </div>

            {adding ? (
              <form action={addChannel} className="flex flex-wrap items-end gap-2">
                <div className="w-64 space-y-1.5">
                  <Label htmlFor="type">类型</Label>
                  <select id="type" name="type" className={SELECT} defaultValue={TYPES[0]}>
                    {TYPES.map((type) => (
                      <option key={type} value={type}>
                        {DEFS[type].label}
                      </option>
                    ))}
                  </select>
                </div>
                <Button type="submit" variant="outline">
                  添加并编辑
                </Button>
              </form>
            ) : null}

            {editing ? (
              <form action={saveChannel} className="space-y-3">
                <input type="hidden" name="id" value={editing.id} />
                <div className="grid gap-3 md:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="name">名称</Label>
                    <Input id="name" name="name" defaultValue={editing.name} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="enabled">启用</Label>
                    <label className="flex h-9 items-center gap-2 text-sm" htmlFor="enabled">
                      <input
                        id="enabled"
                        name="enabled"
                        type="checkbox"
                        defaultChecked={editing.enabled}
                        className="size-4 rounded border-input"
                      />
                      参与发送
                    </label>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="mode">模式</Label>
                    <select id="mode" name="mode" defaultValue={editing.mode} className={SELECT}>
                      <option value="always">总是发</option>
                      <option value="fallback">兜底</option>
                    </select>
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-3">
                  {DEFS[editing.type].fields.map((field) => (
                    <div key={field.key} className="space-y-1.5">
                      <Label htmlFor={field.key}>{field.label}</Label>
                      {field.options ? (
                        <select
                          id={field.key}
                          name={field.key}
                          defaultValue={editing.config[field.key] || field.options[0].value}
                          className={SELECT}
                        >
                          {field.options.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Input
                          id={field.key}
                          name={field.key}
                          type={field.secret ? "password" : "text"}
                          defaultValue={field.secret ? "" : (editing.config[field.key] ?? "")}
                          placeholder={field.secret && editing.config[field.key] ? "已设置，留空＝不改" : ""}
                        />
                      )}
                      {field.hint ? <p className="text-xs text-muted-foreground">{field.hint}</p> : null}
                    </div>
                  ))}
                </div>

                <div className="flex gap-2">
                  <Button type="submit">保存</Button>
                  <Button render={<Link href="/console/channels" />} variant="outline">
                    取消
                  </Button>
                </div>
              </form>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )
}
