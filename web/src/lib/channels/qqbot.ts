/** QQ 官方机器人通道：一项就是一套 AppID/Secret/openid。
 *
 * 只发纯主动消息：请求体不带 msg_id / event_id（被动回复，60 分钟窗口），
 * 也不带 is_wakeup（互动召回，30 天内只有 4 个周期各 1 条，误用会得 40034122）。
 */

import { type Envelope, markdown as renderMarkdown, plain } from "./notice"
import type { Item } from "./store"
import { ready } from "./types"

const API = "https://api.bot.qq.com"
const TIMEOUT = 25_000
const MAX_CHARS = 1000
const MAX_PARTS = 5

type Result = [ok: boolean, note: string]

/** 平台拒收富文本的错误码。只对这几种退回纯文本，超长/限频之类的直接报失败。 */
const MD_REJECTED = new Set(["40034008", "40034011", "40034024", "40034124", "40034127"])

const tokens = new Map<string, { token: string; exp: number }>()

async function accessToken(appid: string, secret: string): Promise<string> {
  const hit = tokens.get(appid)
  if (hit && Date.now() < hit.exp - 60_000) return hit.token
  const res = await fetch(`${API}/app/getAppAccessToken`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId: appid, clientSecret: secret }),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  // 失败也是 HTTP 200，必须看 body 里的 code
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string
    expires_in?: string | number
    code?: number
    message?: string
  }
  if (!body.access_token) throw new Error(`qqbot ${body.code ?? res.status} ${body.message ?? "取 token 失败"}`)
  const exp = Date.now() + Number(body.expires_in ?? 7200) * 1000
  tokens.set(appid, { token: body.access_token, exp })
  return body.access_token
}

/** 单行超过上限时按码点硬切，避免切坏表情符号。 */
function chunks(line: string): string[] {
  if (line.length <= MAX_CHARS) return [line]
  const chars = Array.from(line)
  const out: string[] = []
  for (let i = 0; i < chars.length; i += MAX_CHARS) out.push(chars.slice(i, i + MAX_CHARS).join(""))
  return out
}

/** 按行装包，每包不超过 MAX_CHARS；超过 MAX_PARTS 的部分截断。 */
function split(body: string): string[] {
  const all: string[] = []
  let cur = ""
  for (const line of body.split("\n")) {
    for (const piece of chunks(line)) {
      if (cur && cur.length + 1 + piece.length > MAX_CHARS) {
        all.push(cur)
        cur = piece
      } else {
        cur = cur ? `${cur}\n${piece}` : piece
      }
    }
  }
  if (cur) all.push(cur)
  if (all.length <= MAX_PARTS) return all
  const kept = all.slice(0, MAX_PARTS)
  kept[MAX_PARTS - 1] += "\n…（其余见看板）"
  return kept
}

async function post(item: Item, payload: Record<string, unknown>): Promise<string> {
  const token = await accessToken(item.config.appid, item.config.app_secret)
  const openid = item.config.openid
  const res = await fetch(`${API}/v2/users/${encodeURIComponent(openid)}/messages`, {
    method: "POST",
    headers: { Authorization: `QQBot ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  const body = (await res.json().catch(() => ({}))) as { id?: string; code?: number; message?: string }
  if (!res.ok || body.code) throw new Error(`qqbot ${body.code ?? res.status} ${body.message ?? "发送失败"}`)
  return body.id ?? "ok"
}

/** Markdown 优先按空行切段，单段过长再退回按行切，避免把成对的加粗/链接截断。 */
function splitMarkdown(body: string): string[] {
  const out: string[] = []
  let cur = ""
  for (const block of body.split(/\n{2,}/)) {
    const piece = block.trim()
    if (!piece) continue
    if (piece.length > MAX_CHARS) {
      if (cur) {
        out.push(cur)
        cur = ""
      }
      out.push(...split(piece))
      continue
    }
    if (cur && cur.length + 2 + piece.length > MAX_CHARS) {
      out.push(cur)
      cur = piece
    } else {
      cur = cur ? `${cur}\n\n${piece}` : piece
    }
  }
  if (cur) out.push(cur)
  if (out.length <= MAX_PARTS) return out
  const kept = out.slice(0, MAX_PARTS)
  kept[MAX_PARTS - 1] += "\n\n…（其余见看板）"
  return kept
}

/** 内嵌键盘：只放一行「跳转」按钮，老客户端给一句提示。 */
function keyboard(button?: { label: string; url: string }) {
  if (!button?.url) return undefined
  const label = button.label.slice(0, 10)
  return {
    content: {
      rows: [
        {
          buttons: [
            {
              id: "board",
              render_data: { label, visited_label: label, style: 1 },
              action: { type: 0, permission: { type: 2 }, data: button.url, unsupport_tips: "请升级手机 QQ 后查看" },
            },
          ],
        },
      ],
    },
  }
}

async function postParts(item: Item, body: string, button: { label: string; url: string } | undefined, markdown: boolean): Promise<Result> {
  const parts = markdown ? splitMarkdown(body) : split(body)
  let last = ""
  try {
    for (let i = 0; i < parts.length; i += 1) {
      const payload: Record<string, unknown> = markdown
        ? { msg_type: 2, markdown: { content: parts[i] } }
        : { msg_type: 0, content: parts[i] }
      // 按钮只挂在最后一片上，避免同一条提醒出现多个同样的按钮
      if (button && i === parts.length - 1) payload.keyboard = keyboard(button)
      last = await post(item, payload)
    }
    return [true, `${last}${parts.length > 1 ? ` · ${parts.length} 条` : ""}`]
  } catch (err) {
    return [false, `${err instanceof Error ? err.message : String(err)}`.slice(0, 300)]
  }
}

/** 主动消息推给绑定用户：富文本优先，平台拒收则退回纯文本；跳转做成按钮。 */
export async function send(item: Item, env: Envelope): Promise<Result> {
  if (!ready(item.type, item.config)) return [false, "机器人 AppID / AppSecret / openid 未配置齐全"]
  const body = renderMarkdown(env.notice)
  const url = env.notice.url
  const button = url ? { label: env.notice.kind === "due" ? "打开事项" : "打开看板", url } : undefined
  if ((item.config.format || "markdown") === "markdown" && body.trim()) {
    const [ok, note] = await postParts(item, body, button, true)
    if (ok) return [true, `md ${note}`]
    const code = /qqbot (\d+)/.exec(note)?.[1] ?? ""
    if (!MD_REJECTED.has(code)) return [false, note]
    const [ok2, note2] = await postParts(item, plain(env.notice), undefined, false)
    return ok2 ? [true, `纯文本回退(${code}) ${note2}`] : [false, note2]
  }
  const [ok, note] = await postParts(item, plain(env.notice), undefined, false)
  return ok ? [true, `bot ${note}`] : [false, note]
}

/** 被动回复，只在收到事件后 60 分钟内可用。绑定确认走这条。 */
export async function reply(item: Item, msgId: string, text: string): Promise<Result> {
  try {
    const id = await post(item, { msg_type: 0, content: text, msg_id: msgId, msg_seq: 1 })
    return [true, `bot ${id}`]
  } catch (err) {
    return [false, `${err instanceof Error ? err.message : String(err)}`.slice(0, 300)]
  }
}
