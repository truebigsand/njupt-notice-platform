/** QQ OneBot 通道：一项就是一台协议端（NapCat 等），按 OneBot v11 发私聊。 */

import { type Envelope, plain } from "./notice"
import type { Item } from "./store"
import { ready } from "./types"

const TIMEOUT = 25_000

type Result = [ok: boolean, note: string]

export async function send(item: Item, env: Envelope): Promise<Result> {
  if (!ready(item.type, item.config)) return [false, "OneBot 地址或收件 QQ 未配置"]
  const target = Number(item.config.default_uin)
  if (!Number.isFinite(target) || target <= 0) return [false, "收件 QQ 号不是有效号码"]

  // 内置 WebSocket 不能带请求头，OneBot 的令牌走 access_token 查询参数
  let url = item.config.url
  const token = (item.config.token ?? "").trim()
  if (token) {
    try {
      const parsed = new URL(url)
      parsed.searchParams.set("access_token", token)
      url = parsed.toString()
    } catch {
      url = `${url}${url.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`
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

    // 地址不合法时 WebSocket 会同步抛错；不接住就会把整条通知（含同族的邮件）拖成 500
    let socket: WebSocket
    try {
      socket = new WebSocket(url)
    } catch (err) {
      resolve([false, `OneBot 地址无法解析：${err instanceof Error ? err.message : String(err)}`])
      return
    }
    const timer = setTimeout(() => done([false, "等待 OneBot 响应超时"]), TIMEOUT)

    socket.addEventListener("open", () => {
      socket.send(
        JSON.stringify({
          action: "send_private_msg",
          params: { user_id: target, message: plain(env.notice) },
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
