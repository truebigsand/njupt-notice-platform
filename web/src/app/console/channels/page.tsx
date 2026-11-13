import { connection } from "next/server"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { editable, ready } from "@/lib/config"
import { db } from "@/lib/db"
import { fmt } from "@/lib/format"
import { channelLabel } from "@/lib/notice"

import { saveChannels, testChannel } from "./actions"

export const instant = false

export const metadata = { title: "通知通道" }

const SECRET_SUFFIX = ["password", "token", "secret"]

function isSecret(key: string) {
  return SECRET_SUFFIX.some((suffix) => key.endsWith(suffix))
}

type Field = { key: string; label: string; hint?: string; type?: string }

const SMTP_FIELDS: Field[] = [
  { key: "smtp_host", label: "SMTP 主机" },
  { key: "smtp_port", label: "SMTP 端口" },
  { key: "smtp_ssl", label: "安全方式", hint: "true=SSL(465)，false=STARTTLS(587)" },
  { key: "smtp_user", label: "发件账号" },
  { key: "smtp_password", label: "发件口令", hint: "留空＝不改", type: "password" },
  { key: "smtp_to", label: "收件人", hint: "多个用英文逗号分隔" },
  { key: "from_name", label: "显示名 · 控制台", hint: "控制台自己发测试邮件时显示" },
  { key: "from_name_notice", label: "显示名 · 通知平台", hint: "看板提醒与每日摘要" },
  { key: "from_name_reading", label: "显示名 · 读报", hint: "读报推送" },
]

const QQ_FIELDS: Field[] = [
  { key: "qq_url", label: "OneBot 地址", hint: "ws://主机:端口" },
  { key: "qq_token", label: "OneBot token", hint: "留空＝不改", type: "password" },
  { key: "qq_default_uin", label: "默认收件 QQ" },
]

const BOT_FIELDS: Field[] = [
  { key: "qqbot_appid", label: "AppID", hint: "QQ 开放平台 → 开发设置" },
  { key: "qqbot_app_secret", label: "AppSecret", hint: "留空＝不改", type: "password" },
  { key: "qqbot_openid", label: "收件 openid", hint: "在 QQ 里给机器人发一句话后自动写入" },
]

const TRANSPORTS = [
  { value: "bot", label: "官方机器人" },
  { value: "onebot", label: "OneBot" },
  { value: "auto", label: "官方机器人优先，确定没发出去时回落 OneBot" },
]

export default async function ChannelsPage(props: { searchParams: Promise<{ msg?: string }> }) {
  await connection()
  const { msg } = await props.searchParams
  await ready(true)
  const conf = editable()
  const value = (key: string) => (isSecret(key) ? "" : (conf[`channels.${key}`] ?? ""))
  const isSet = (key: string) => Boolean(conf[`channels.${key}`])
  const tests = await db.channel_tests.findMany({ orderBy: { ts: "desc" }, take: 8 })

  return (
    <>
      <h1 className="text-xl font-semibold">通知通道</h1>
      {msg ? (
        <div className="rounded-lg border bg-muted/40 px-4 py-2 text-sm">{msg}</div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>邮件（SMTP）</CardTitle>
          <CardDescription>
            保存后立即生效。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={saveChannels} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              {SMTP_FIELDS.map((field) => (
                <div key={field.key} className="space-y-1.5">
                  <Label htmlFor={field.key}>{field.label}</Label>
                  {field.key === "smtp_ssl" ? (
                    <select
                      id={field.key}
                      name={field.key}
                      defaultValue={value(field.key) || "false"}
                      className="h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      <option value="false">STARTTLS（587）</option>
                      <option value="true">SSL（465）</option>
                    </select>
                  ) : (
                    <Input
                      id={field.key}
                      name={field.key}
                      type={field.type === "password" ? "password" : "text"}
                      defaultValue={value(field.key)}
                      placeholder={isSecret(field.key) && isSet(field.key) ? "已设置，留空＝不改" : ""}
                    />
                  )}
                  {field.hint ? <p className="text-xs text-muted-foreground">{field.hint}</p> : null}
                </div>
              ))}
            </div>

            <div className="border-t pt-4">
              <h3 className="mb-3 text-sm font-medium">QQ（OneBot）</h3>
              <div className="grid gap-4 md:grid-cols-3">
                {QQ_FIELDS.map((field) => (
                  <div key={field.key} className="space-y-1.5">
                    <Label htmlFor={field.key}>{field.label}</Label>
                    <Input
                      id={field.key}
                      name={field.key}
                      type={field.type === "password" ? "password" : "text"}
                      defaultValue={value(field.key)}
                      placeholder={isSecret(field.key) && isSet(field.key) ? "已设置，留空＝不改" : ""}
                    />
                    {field.hint ? <p className="text-xs text-muted-foreground">{field.hint}</p> : null}
                  </div>
                ))}
              </div>
            </div>

            <div className="border-t pt-4">
              <h3 className="mb-3 text-sm font-medium">QQ 官方机器人</h3>
              <div className="grid gap-4 md:grid-cols-3">
                {BOT_FIELDS.map((field) => (
                  <div key={field.key} className="space-y-1.5">
                    <Label htmlFor={field.key}>{field.label}</Label>
                    <Input
                      id={field.key}
                      name={field.key}
                      type={field.type === "password" ? "password" : "text"}
                      defaultValue={value(field.key)}
                      placeholder={isSecret(field.key) && isSet(field.key) ? "已设置，留空＝不改" : ""}
                    />
                    {field.hint ? <p className="text-xs text-muted-foreground">{field.hint}</p> : null}
                  </div>
                ))}
                <div className="space-y-1.5">
                  <Label htmlFor="qq_transport">QQ 出口</Label>
                  <select
                    id="qq_transport"
                    name="qq_transport"
                    defaultValue={value("qq_transport") || "bot"}
                    className="h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    {TRANSPORTS.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-muted-foreground">三项 AppID/AppSecret/openid 齐全才走官方机器人</p>
                </div>
              </div>
            </div>

            <Button type="submit">保存设置</Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>基础测试</CardTitle>
          <CardDescription>点一下立刻发出，结果当场回显并入库，不等任何定时任务。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {[
              { which: "qq", label: "发一条 QQ" },
              { which: "mail", label: "发一封邮件" },
              { which: "both", label: "各发一条" },
            ].map((item) => (
              <form key={item.which} action={testChannel}>
                <input type="hidden" name="which" value={item.which} />
                <Button type="submit" variant={item.which === "both" ? "default" : "outline"}>
                  {item.label}
                </Button>
              </form>
            ))}
          </div>
          <form action={testChannel} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="which" value="both" />
            <div className="min-w-64 flex-1 space-y-1.5">
              <Label htmlFor="text">自定义测试正文（可留空）</Label>
              <Input id="text" name="text" placeholder="留空则用默认正文" />
            </div>
            <Button type="submit" variant="outline">
              用这段正文测试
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
                  <TableHead className="w-20">通道</TableHead>
                  <TableHead className="w-20">结果</TableHead>
                  <TableHead>说明</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tests.map((row) => (
                  <TableRow key={String(row.id)}>
                    <TableCell className="whitespace-nowrap">{fmt(row.ts)}</TableCell>
                    <TableCell>{channelLabel(row.channel)}</TableCell>
                    <TableCell>
                      <Badge variant={row.ok ? "secondary" : "destructive"}>{row.ok ? "成功" : "失败"}</Badge>
                    </TableCell>
                    <TableCell className="max-w-0 truncate text-muted-foreground" title={row.note}>{row.note}</TableCell>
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
