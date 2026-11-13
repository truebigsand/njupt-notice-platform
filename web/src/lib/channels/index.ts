/** 通道分发：按族挑启用的通道，always 全发，fallback 只在该族一条都没发成时才试。 */

import { loadItems, type Item } from "./store"
import { DEFS, type Family } from "./types"
import * as onebot from "./onebot"
import * as qqbot from "./qqbot"
import * as smtp from "./smtp"

export type Result = [ok: boolean, note: string]

export type Message = {
  subject: string
  text: string
  html?: string
  kind?: string
  /** 富文本正文与跳转按钮，只有支持它的通道会用（QQ 官方机器人） */
  markdown?: string
  button?: { label: string; url: string }
}

function label(item: Item): string {
  return item.name || item.id
}

export async function sendVia(item: Item, msg: Message): Promise<Result> {
  if (item.type === "smtp") return smtp.send(item, msg)
  if (item.type === "qqbot") return qqbot.send(item, msg)
  if (item.type === "onebot") return onebot.send(item, msg.text)
  return [false, `未知通道类型 ${item.type}`]
}

async function deliver(family: Family, msg: Message): Promise<Result> {
  const items = (await loadItems()).filter((item) => item.enabled && DEFS[item.type]?.family === family)
  if (!items.length) return [false, family === "mail" ? "邮件通道未配置" : "QQ 通道未配置"]

  const done: Array<{ name: string; note: string }> = []
  const failures: string[] = []

  for (const item of items.filter((entry) => entry.mode === "always")) {
    const [ok, note] = await sendVia(item, msg)
    if (ok) done.push({ name: label(item), note })
    else failures.push(`${label(item)}: ${note}`)
  }

  if (!done.length) {
    for (const item of items.filter((entry) => entry.mode === "fallback")) {
      const [ok, note] = await sendVia(item, msg)
      if (ok) return [true, `${label(item)}（兜底）: ${note}`.slice(0, 300)]
      failures.push(`${label(item)}: ${note}`)
    }
    return [false, failures.join("；").slice(0, 300)]
  }

  if (done.length === 1 && !failures.length) return [true, done[0].note]
  const parts = done.map((entry) => `${entry.name}: ${entry.note}`)
  if (failures.length) parts.push(`失败 ${failures.join("；")}`)
  return [true, parts.join("；").slice(0, 300)]
}

/** 按族发一条：mail 对应 smtp，qq 对应机器人或 OneBot。结果键仍是 qq / mail。 */
export async function notify(
  subject: string,
  text: string,
  opts: {
    html?: string
    qq?: boolean
    mail?: boolean
    kind?: string
    markdown?: string
    button?: { label: string; url: string }
  } = {},
): Promise<Record<string, Result>> {
  const families: Family[] = []
  if (opts.mail) families.push("mail")
  if (opts.qq) families.push("qq")
  const out: Record<string, Result> = {}
  const msg: Message = {
    subject,
    text,
    html: opts.html,
    kind: opts.kind,
    markdown: opts.markdown,
    button: opts.button,
  }
  await Promise.all(
    families.map(async (family) => {
      out[family] = await deliver(family, msg)
    }),
  )
  return out
}

/** 拿指定通道发一条，控制台的测试按钮就用这个。 */
export async function testItem(id: string, msg: Message): Promise<Result> {
  const item = (await loadItems()).find((entry) => entry.id === id)
  if (!item) return [false, "通道不存在"]
  return sendVia(item, msg)
}
