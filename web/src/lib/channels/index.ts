/** 通道分发：按族挑启用的通道，always 全发，fallback 只在该族一条都没发成时才试。
 *
 * 投递结果在这里落 deliveries —— 账本只有一个写点，而且每行带得出是哪条通道发的。
 */

import { db } from "@/lib/db"

import { expand } from "./expand"
import { type Envelope, type Notice, subjectOf } from "./notice"
import { loadItems, type Item } from "./store"
import { DEFS, type Family } from "./types"
import * as onebot from "./onebot"
import * as qqbot from "./qqbot"
import * as smtp from "./smtp"

export type Result = [ok: boolean, note: string]

/** 一次通道投递：channelId 是通道条目的 id，事后能追到具体是哪条通道。 */
export type Sent = {
  channelId: string
  channelType: string
  name: string
  family: Family
  ok: boolean
  note: string
}

function label(item: Item): string {
  return item.name || item.id
}

export async function sendVia(item: Item, env: Envelope): Promise<Result> {
  if (item.type === "smtp") return smtp.send(item, env)
  if (item.type === "qqbot") return qqbot.send(item, env)
  if (item.type === "onebot") return onebot.send(item, env)
  return [false, `未知通道类型 ${item.type}`]
}

async function deliver(family: Family, env: Envelope): Promise<{ summary: Result; sent: Sent[] }> {
  const items = (await loadItems()).filter((item) => item.enabled && DEFS[item.type]?.family === family)
  if (!items.length) {
    return { summary: [false, family === "mail" ? "邮件通道未配置" : "QQ 通道未配置"], sent: [] }
  }

  const sent: Sent[] = []
  const attempt = async (item: Item) => {
    const [ok, note] = await sendVia(item, env)
    sent.push({ channelId: item.id, channelType: item.type, name: label(item), family, ok, note })
    return ok
  }

  for (const item of items.filter((entry) => entry.mode === "always")) await attempt(item)
  if (!sent.some((entry) => entry.ok)) {
    for (const item of items.filter((entry) => entry.mode === "fallback")) {
      if (await attempt(item)) break
    }
  }

  const ok = sent.some((entry) => entry.ok)
  const note = sent.map((entry) => `${entry.ok ? "" : "失败 "}${entry.name}: ${entry.note}`).join("；")
  return { summary: [ok, note.slice(0, 300)], sent }
}

function dueOf(notice: Notice): Map<string, string> {
  const out = new Map<string, string>()
  for (const item of notice.items ?? []) {
    if (item.id !== undefined && item.due) out.set(String(item.id), item.due)
  }
  return out
}

/** 一次投递落一行：每个通道条目 × 每个相关事项。批次（小时合并、日报）因此仍能按事项去重。 */
async function record(
  subject: string,
  notice: Notice,
  itemIds: number[],
  sent: Sent[],
  kind: string,
): Promise<void> {
  if (!sent.length) return
  const dues = dueOf(notice)
  const ids: Array<bigint | null> = itemIds.length ? itemIds.map((id) => BigInt(id)) : [null]
  const rows = sent.flatMap((entry) =>
    ids.map((itemId) => {
      const due = itemId === null ? undefined : dues.get(String(itemId))
      return {
        subject: subject.slice(0, 300),
        kind: (kind || "console").slice(0, 40),
        family: entry.family,
        channel_id: entry.channelId,
        channel_type: entry.channelType,
        item_id: itemId,
        due_at: due ? new Date(due) : null,
        ok: entry.ok,
        note: entry.note.slice(0, 500),
      }
    }),
  )
  try {
    await db.deliveries.createMany({ data: rows })
  } catch (err) {
    // 记账失败不影响已经发出去的消息，但要在日志里留痕
    console.error("[deliver] 记账失败", err)
  }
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
    /** 语义负载：{kind, item_ids, title, notes, gaps, url, push_kind} */
    notice?: unknown
  } = {},
): Promise<Record<string, Result>> {
  const { notice, itemIds, ledgerKind } = await expand(opts.notice, {
    subject,
    text,
    html: opts.html ?? "",
  })
  const env: Envelope = { notice, kind: opts.kind ?? "console" }

  const families: Family[] = []
  if (opts.mail) families.push("mail")
  if (opts.qq) families.push("qq")

  const out: Record<string, Result> = {}
  const sent: Sent[] = []
  await Promise.all(
    families.map(async (family) => {
      const result = await deliver(family, env)
      out[family] = result.summary
      sent.push(...result.sent)
    }),
  )
  await record(subjectOf(notice, subject), notice, itemIds, sent, ledgerKind || opts.kind || "console")
  return out
}

/** 拿指定通道发一条并记账，控制台的测试按钮就用这个。 */
export async function testItem(id: string, notice: Notice): Promise<Result> {
  const item = (await loadItems()).find((entry) => entry.id === id)
  if (!item) return [false, "通道不存在"]
  const [ok, note] = await sendVia(item, { notice, kind: "console" })
  await record(subjectOf(notice, "通道测试"), notice, [], [
    { channelId: item.id, channelType: item.type, name: label(item), family: DEFS[item.type].family, ok, note },
  ], "test")
  return [ok, note]
}
