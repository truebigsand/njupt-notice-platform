/** 把外部传来的语义负载还原成渲染用的 Notice。
 *
 * Python 只说「关于哪些事项、哪一档时间」，标题、截止时间、群名在这里补。
 * 呈现因此只有一个生产者：调用方不再需要知道日期怎么格式化、群名缺了填什么。
 */

import { db } from "@/lib/db"

import { type Notice, type NoticeBlock, type NoticeItem, type NoticeSection, toNotice } from "./notice"

export type Fallback = { subject: string; text: string; html: string }

export type Expanded = {
  notice: Notice
  /** 本次投递涉及的事项，记账按它逐条落行 */
  itemIds: number[]
  /** 账本里的类型（due24 / new / digest / test），由调用方给 */
  ledgerKind: string
}

const KINDS = new Set(["due", "new", "digest", "test"])

function idList(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  // 必须整数：BigInt(1.5) 会抛 RangeError，把整条通知打成 500
  return value.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0)
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v)).filter(Boolean) : []
}

async function itemsOf(ids: number[]): Promise<NoticeItem[]> {
  if (!ids.length) return []
  const rows = await db.items.findMany({
    where: { id: { in: ids.map((id) => BigInt(id)) } },
    select: { id: true, title: true, due_at: true, group_name: true, group_id: true, status: true },
  })
  const byId = new Map(rows.map((row) => [Number(row.id), row]))
  return ids.flatMap((id) => {
    const row = byId.get(id)
    if (!row) return []
    return [
      {
        id,
        title: row.title,
        due: row.due_at ? row.due_at.toISOString() : null,
        group: row.group_name || String(row.group_id),
        status: row.status,
      },
    ]
  })
}

function blockOf(raw: unknown): NoticeBlock | null {
  if (typeof raw !== "object" || raw === null) return null
  const b = raw as Record<string, unknown>
  const type = String(b.type ?? "")
  if (type === "image") {
    const src = String(b.src ?? "").trim()
    return src ? { type: "image", src } : null
  }
  const text = String(b.text ?? "").trim()
  if (!text) return null
  if (type === "lead" || type === "para" || type === "quote") return { type, text }
  return null
}

function sectionsOf(value: unknown): NoticeSection[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((raw) => {
    if (typeof raw !== "object" || raw === null) return []
    const s = raw as Record<string, unknown>
    const blocks = Array.isArray(s.blocks) ? s.blocks.flatMap((b) => blockOf(b) ?? []) : []
    if (!blocks.length) return []
    return [{ label: s.label == null ? undefined : String(s.label), blocks }]
  })
}

export async function expand(raw: unknown, fallback: Fallback): Promise<Expanded> {
  if (typeof raw !== "object" || raw === null) {
    return { notice: toNotice(raw, fallback), itemIds: [], ledgerKind: "" }
  }
  const r = raw as Record<string, unknown>
  const kind = String(r.kind ?? "")

  // 读报：内容块由抓取端给，版式在这里定
  if (kind === "reading") {
    return {
      notice: {
        kind: "reading",
        title: r.title == null ? undefined : String(r.title),
        kicker: r.kicker == null ? undefined : String(r.kicker),
        cover: typeof r.cover === "string" && r.cover ? r.cover : undefined,
        sections: sectionsOf(r.sections),
        url: typeof r.url === "string" ? r.url : undefined,
      },
      itemIds: [],
      ledgerKind: String(r.push_kind ?? "reading"),
    }
  }

  const ids = idList(r.item_ids)
  // 没有 item_ids 的（老调用方、纯文本）仍按原样处理
  if (!KINDS.has(kind) || (!ids.length && kind !== "test")) {
    return { notice: toNotice(raw, fallback), itemIds: [], ledgerKind: String(r.push_kind ?? kind) }
  }
  const notice: Notice = {
    kind: kind as Notice["kind"],
    title: r.title == null ? undefined : String(r.title),
    items: await itemsOf(ids),
    notes: strings(r.notes),
    gaps: strings(r.gaps),
    url: typeof r.url === "string" ? r.url : undefined,
  }
  return { notice, itemIds: ids, ledgerKind: String(r.push_kind ?? kind) }
}
