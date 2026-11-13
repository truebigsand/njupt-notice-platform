import { connection } from "next/server"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { loadItems } from "@/lib/channels/store"
import { DEFS, TYPES } from "@/lib/channels/types"
import { db } from "@/lib/db"
import { fmt } from "@/lib/format"

import { addChannel, deleteChannel, moveChannel, saveChannel, testChannel } from "./actions"

export const instant = false

export const metadata = { title: "通知通道" }

const SELECT = "h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"

export default async function ChannelsPage(props: { searchParams: Promise<{ msg?: string }> }) {
  await connection()
  const { msg } = await props.searchParams
  const items = await loadItems()
  const tests = await db.channel_tests.findMany({ orderBy: { ts: "desc" }, take: 8 })
  const labelOf = (id: string) => {
    const item = items.find((entry) => entry.id === id)
    if (item) return `${DEFS[item.type].label} · ${item.name}`
    // 列表化之前的记录里存的是族名
    return { qq: "QQ", mail: "邮件" }[id] ?? id
  }

  return (
    <>
      <h1 className="text-xl font-semibold">通知通道</h1>
      {msg ? <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">{msg}</div> : null}

      <Card>
        <CardHeader>
          <CardTitle>通道列表</CardTitle>
          <CardDescription>
            按顺序发送：模式为「兜底」的通道，只在该族一条都没发成时才会尝试。保存后立即生效。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有通道，先在下面添加一条。</p>
          ) : (
            items.map((item, index) => {
              const def = DEFS[item.type]
              return (
                <div key={item.id} className="space-y-3 rounded-lg border p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">{def.label}</Badge>
                    <span className="text-xs text-muted-foreground">{item.id}</span>
                    <span className="text-sm">{item.enabled ? "启用" : "已停用"}</span>
                    <div className="ml-auto flex gap-2">
                      <form action={moveChannel}>
                        <input type="hidden" name="id" value={item.id} />
                        <input type="hidden" name="delta" value="-1" />
                        <Button type="submit" size="sm" variant="outline" disabled={index === 0}>
                          上移
                        </Button>
                      </form>
                      <form action={moveChannel}>
                        <input type="hidden" name="id" value={item.id} />
                        <input type="hidden" name="delta" value="1" />
                        <Button type="submit" size="sm" variant="outline" disabled={index === items.length - 1}>
                          下移
                        </Button>
                      </form>
                      <form action={deleteChannel}>
                        <input type="hidden" name="id" value={item.id} />
                        <Button type="submit" size="sm" variant="destructive">
                          删除
                        </Button>
                      </form>
                    </div>
                  </div>

                  <form action={saveChannel} className="space-y-3">
                    <input type="hidden" name="id" value={item.id} />
                    <div className="grid gap-3 md:grid-cols-3">
                      <div className="space-y-1.5">
                        <Label htmlFor={`name-${item.id}`}>名称</Label>
                        <Input id={`name-${item.id}`} name="name" defaultValue={item.name} />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor={`enabled-${item.id}`}>启用</Label>
                        <label className="flex h-9 items-center gap-2 text-sm" htmlFor={`enabled-${item.id}`}>
                          <input
                            id={`enabled-${item.id}`}
                            name="enabled"
                            type="checkbox"
                            defaultChecked={item.enabled}
                            className="size-4 rounded border-input"
                          />
                          参与发送
                        </label>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor={`mode-${item.id}`}>模式</Label>
                        <select id={`mode-${item.id}`} name="mode" defaultValue={item.mode} className={SELECT}>
                          <option value="always">总是发</option>
                          <option value="fallback">兜底</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid gap-3 md:grid-cols-3">
                      {def.fields.map((field) => (
                        <div key={field.key} className="space-y-1.5">
                          <Label htmlFor={`${item.id}-${field.key}`}>{field.label}</Label>
                          {field.options ? (
                            <select
                              id={`${item.id}-${field.key}`}
                              name={field.key}
                              defaultValue={item.config[field.key] || field.options[0].value}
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
                              id={`${item.id}-${field.key}`}
                              name={field.key}
                              type={field.secret ? "password" : "text"}
                              defaultValue={field.secret ? "" : (item.config[field.key] ?? "")}
                              placeholder={field.secret && item.config[field.key] ? "已设置，留空＝不改" : ""}
                            />
                          )}
                          {field.hint ? <p className="text-xs text-muted-foreground">{field.hint}</p> : null}
                        </div>
                      ))}
                    </div>

                    <Button type="submit">保存这一条</Button>
                  </form>
                </div>
              )
            })
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>添加通道</CardTitle>
          <CardDescription>同一种类型可以加多条，比如两个收件邮箱。</CardDescription>
        </CardHeader>
        <CardContent>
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
              添加
            </Button>
          </form>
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
            <div className="space-y-1.5">
              <Label htmlFor="rich">格式</Label>
              <label className="flex h-9 items-center gap-2 text-sm" htmlFor="rich">
                <input id="rich" name="rich" type="checkbox" className="size-4 rounded border-input" />
                用富文本
              </label>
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
    </>
  )
}
