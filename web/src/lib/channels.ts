import nodemailer from "nodemailer"

import { ready, section } from "./config"
import { botReady, sendBot } from "./qqbot"

const TIMEOUT = 25_000

type Result = [ok: boolean, note: string]

function flag(value: unknown): boolean {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase())
}

function channels() {
  return section("channels")
}

/** 按用途取发件显示名：读报用「读报」、看板提醒用「通知平台」、其余用默认。 */
export function nameFor(kind: string): string {
  const c = channels()
  return String(c[`from_name_${kind}`] ?? c.from_name ?? "NJUPT 控制台")
}

/** 官方接口确定没发出去的码。只有这几种才允许在 auto 模式切到 OneBot：
 *  超时、5xx、频控属于未确认状态，回退会把同一条提醒发两遍。 */
const NOT_SENT = new Set(["10004", "100007", "100016", "11255", "40034105", "40054004", "40054013", "40054016"])

function notSent(note: string): boolean {
  const code = /qqbot (\d+)/.exec(note)?.[1]
  return code ? NOT_SENT.has(code) : false
}

/** 给一个 QQ 号发私聊。默认走官方机器人主动消息，qq_transport=onebot 时走 OneBot v11 WS。 */
export async function sendQQ(text: string, uin?: number | string): Promise<Result> {
  await ready(true) // 通道与凭据随时可能在控制台改掉，发送前重读一遍，别用进程里那份旧值
  const c = channels()
  const mode = String(c.qq_transport ?? "bot").trim().toLowerCase()
  if (mode !== "onebot" && botReady()) {
    const [ok, note] = await sendBot(text)
    if (ok || mode !== "auto" || !notSent(note)) return [ok, note]
  }
  const raw = String(c.qq_url ?? "").trim()
  if (!raw) return [false, "QQ 通道未配置"]
  const target = uin || c.qq_default_uin
  if (!target) return [false, "没有收件 QQ 号"]

  // 内置 WebSocket 不能带请求头，OneBot 的令牌走 access_token 查询参数
  let url = raw
  const token = String(c.qq_token ?? "").trim()
  if (token) {
    try {
      const parsed = new URL(raw)
      parsed.searchParams.set("access_token", token)
      url = parsed.toString()
    } catch {
      url = `${raw}${raw.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`
    }
  }

  const echo = `console-${Date.now()}`

  return new Promise<Result>((resolve) => {
    let settled = false
    const done = (res: Result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {
        // 已关闭
      }
      resolve(res)
    }

    const socket = new WebSocket(url)
    const timer = setTimeout(() => done([false, "等待 OneBot 响应超时"]), TIMEOUT)

    socket.addEventListener("open", () => {
      socket.send(
        JSON.stringify({
          action: "send_private_msg",
          params: { user_id: Number(target), message: text },
          echo,
        }),
      )
    })
    socket.addEventListener("message", (event) => {
      try {
        const payload = JSON.parse(String(event.data)) as { echo?: string; status?: string; retcode?: number; message?: string }
        // 上行事件（meta_event 等）没有 retcode，跳过；动作回执一定有
        if (payload.echo !== echo && payload.retcode === undefined) return
        const ok = payload.status === "ok" || payload.retcode === 0
        const note = ok ? JSON.stringify(payload).slice(0, 300) : `retcode ${payload.retcode}${payload.message ? ` ${payload.message}` : ""}`
        done([ok, note])
      } catch {
        // 非 JSON 帧忽略
      }
    })
    socket.addEventListener("error", () => done([false, "连接 OneBot 失败，检查地址与令牌"]))
    socket.addEventListener("close", () => done([false, "OneBot 连接已关闭"]))
  })
}

export async function sendMail(subject: string, text: string, html = "", kind = "console"): Promise<Result> {
  await ready()
  const c = channels()
  const host = String(c.smtp_host ?? "")
  const user = String(c.smtp_user ?? "")
  const pass = String(c.smtp_password ?? "")
  if (!host || !user || !pass) return [false, "邮件通道未配置"]

  const from = String(c.smtp_to ?? user)
  const port = Number(c.smtp_port ?? 587)
  const secure = flag(c.smtp_ssl)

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
    await transport.sendMail({
      from: { name: nameFor(kind), address: user },
      to: from,
      subject,
      text,
      html: html || undefined,
    })
    return [true, `ok · From=${nameFor(kind)} <${user}>`]
  } catch (err) {
    return [false, `${err instanceof Error ? err.name : "Error"}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300)]
  }
}

/** 按需发 QQ / 邮件，返回每通道结果；kind 决定邮件发件显示名。两路并发，总耗时取慢的那一路。 */
export async function notify(
  subject: string,
  text: string,
  opts: { html?: string; qq?: boolean; mail?: boolean; uin?: number | string; kind?: string } = {},
): Promise<Record<string, Result>> {
  const out: Record<string, Result> = {}
  const jobs: Array<Promise<void>> = []
  if (opts.qq) jobs.push(sendQQ(text, opts.uin).then((r) => { out.qq = r }))
  if (opts.mail) {
    jobs.push(sendMail(subject, text, opts.html ?? "", opts.kind ?? "console").then((r) => { out.mail = r }))
  }
  await Promise.all(jobs)
  return out
}
