/** QQ 官方机器人通道：一项就是一套 AppID/Secret/openid。
 *
 * 只发纯主动消息：请求体不带 msg_id / event_id（被动回复，60 分钟窗口），
 * 也不带 is_wakeup（互动召回，30 天内只有 4 个周期各 1 条，误用会得 40034122）。
 */

import type { Item } from "./store"
import { ready } from "./types"

const API = "https://api.bot.qq.com"
const TIMEOUT = 25_000
const MAX_CHARS = 1000
const MAX_PARTS = 5

type Result = [ok: boolean, note: string]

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

/** 主动消息推给绑定用户；分多条时逐条发，任一条失败即整体失败。 */
export async function send(item: Item, text: string): Promise<Result> {
  if (!ready(item.type, item.config)) return [false, "机器人 AppID / AppSecret / openid 未配置齐全"]
  const parts = split(text)
  let last = ""
  try {
    for (const part of parts) last = await post(item, { msg_type: 0, content: part })
    return [true, `bot ${last}${parts.length > 1 ? ` · ${parts.length} 条` : ""}`]
  } catch (err) {
    return [false, `${err instanceof Error ? err.message : String(err)}`.slice(0, 300)]
  }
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
