/** 邮件通道：一项就是一台 SMTP 出口，收件人与显示名都在这一项里。 */

import nodemailer from "nodemailer"

import type { Item } from "./store"
import { ready } from "./types"

const TIMEOUT = 25_000
/** 总上限：域名解析出多个地址时 nodemailer 会逐个重试，每次各占一个连接超时，整体能拖到两三分钟 */
const CAP = 40_000

type Result = [ok: boolean, note: string]

function nameFor(item: Item, kind: string): string {
  const c = item.config
  return c[`from_name_${kind}`] || c.from_name || "NJUPT 控制台"
}

export async function send(
  item: Item,
  msg: { subject: string; text: string; html?: string; kind?: string },
): Promise<Result> {
  if (!ready(item.type, item.config)) return [false, "邮件通道未配置"]

  const c = item.config
  const host = c.host
  const user = c.user
  const pass = c.password ?? ""
  const to = c.to || user
  const port = Number(c.port || 587)
  const secure = ["1", "true", "yes", "on"].includes((c.ssl ?? "").toLowerCase())
  const name = nameFor(item, msg.kind ?? "console")

  try {
    const transport = nodemailer.createTransport({
      host,
      port,
      secure,
      requireTLS: !secure,
      auth: { user, pass },
      connectionTimeout: TIMEOUT,
      greetingTimeout: TIMEOUT,
      socketTimeout: TIMEOUT,
    })
    const timer = setTimeout(() => transport.close(), CAP)
    try {
      await transport.sendMail({
        from: { name, address: user },
        to,
        subject: msg.subject,
        text: msg.text,
        html: msg.html || undefined,
      })
    } finally {
      clearTimeout(timer)
    }
    return [true, `ok · ${name} <${user}> → ${to}`]
  } catch (err) {
    return [false, `${err instanceof Error ? err.name : "Error"}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300)]
  }
}
