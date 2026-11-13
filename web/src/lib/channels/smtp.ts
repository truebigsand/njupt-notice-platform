/** 邮件通道：一项就是一台 SMTP 出口，收件人与显示名都在这一项里。 */

import nodemailer from "nodemailer"

import { type Envelope, html as renderHtml, plain, subjectOf } from "./notice"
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

export async function send(item: Item, env: Envelope): Promise<Result> {
  if (!ready(item.type, item.config)) return [false, "邮件通道未配置"]

  const c = item.config
  const host = c.host
  const user = c.user
  const pass = c.password ?? ""
  const to = c.to || user
  const port = Number(c.port || 587)
  const secure = ["1", "true", "yes", "on"].includes((c.ssl ?? "").toLowerCase())
  const name = nameFor(item, env.kind)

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
    // 对端不可达时 nodemailer 会把解析出的多个地址逐个重试，close() 也拦不住，
    // 这里自己掐总时长；掐断后迟到的失败要吞掉，否则会变成未处理的 rejection。
    const send = transport.sendMail({
      from: { name, address: user },
      to,
      subject: subjectOf(env.notice, env.notice.subject ?? "通知"),
      text: plain(env.notice),
      html: renderHtml(env.notice) || undefined,
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("发送超时")), CAP)
    })
    try {
      await Promise.race([send, deadline])
    } finally {
      clearTimeout(timer)
      void send.catch(() => {})
      try {
        transport.close()
      } catch {
        // 还没连上时关不掉，忽略
      }
    }
    return [true, `ok · ${name} <${user}> → ${to}`]
  } catch (err) {
    return [false, `${err instanceof Error ? err.name : "Error"}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300)]
  }
}
