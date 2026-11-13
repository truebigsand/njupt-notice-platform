/** 通知内容与三种呈现：每个通道自己选一种（纯文本 / Markdown / HTML），渲染与发送都在通道实现里。 */

const TZ = "Asia/Shanghai"

export type NoticeItem = {
  id?: number | string
  title: string
  /** ISO 时间串，渲染时按东八区格式化 */
  due?: string | null
  group?: string
}

export type Notice = {
  kind: "due" | "new" | "digest" | "test" | "raw"
  /** due: 还有多少时间；digest: 日期；test: 测试正文 */
  title?: string
  items?: NoticeItem[]
  notes?: string[]
  gaps?: string[]
  /** 跳转地址，QQ 机器人会把它做成按钮 */
  url?: string
  /** raw 用：调用方已经拼好的正文 */
  text?: string
  html?: string
  subject?: string
}

/** 一趟发送要带的东西：内容本身，加上用途（决定邮件的发件显示名）。 */
export type Envelope = { notice: Notice; kind: string }

/** 2026-11-16T12:00:00Z → 11-16 20:00 */
export function dueText(iso?: string | null): string {
  if (!iso) return ""
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: TZ,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(date)
    .replace(/\//g, "-")
}

function meta(it: NoticeItem): string {
  const due = dueText(it.due)
  return [due ? `截止 ${due}` : "", it.group ?? ""].filter(Boolean).join(" · ")
}

function summary(notice: Notice, index: number): string {
  const it = notice.items?.[index]
  if (!it) return ""
  const tail = meta(it)
  return tail ? `${it.title} — ${tail}` : it.title
}

/** 邮件与 OneBot 用的纯文本，保持原来的排版。 */
export function plain(notice: Notice): string {
  const items = notice.items ?? []
  if (notice.kind === "raw") return notice.text ?? ""
  if (notice.kind === "test") return notice.title ?? ""
  if (notice.kind === "due") {
    const it = items[0]
    const head = `⏰ ${notice.title ?? ""}`
    if (!it) return head
    const lines = [head, "", `· ${it.title}`]
    const tail = meta(it)
    if (tail) lines.push(`   ${tail}`)
    if (notice.url) lines.push(`   ${notice.url}`)
    return lines.join("\n")
  }
  if (notice.kind === "new") {
    return [`📌 通知平台 · ${items.length} 条新事项`, "", ...items.map((_, i) => `· ${summary(notice, i)}`)].join("\n")
  }
  const parts = [`📋 通知平台 · ${notice.title ?? ""}`, ""]
  if (items.length) {
    parts.push(`【事项 ${items.length} 条】`)
    parts.push(...items.map((_, i) => `· ${summary(notice, i)}`))
  }
  if (notice.notes?.length) {
    parts.push("", "【其余动态】")
    parts.push(...notice.notes.map((note) => `· ${note}`))
  }
  if (notice.gaps?.length) {
    parts.push("", "【采集缺口】")
    parts.push(...notice.gaps.map((gap) => `· ${gap}`))
  }
  if (notice.url) parts.push("", `看板 ${notice.url}`)
  return parts.join("\n")
}

/** QQ 官方机器人的 Markdown：标题、加粗、列表，链接交给按钮。 */
export function markdown(notice: Notice): string {
  const items = notice.items ?? []
  if (notice.kind === "raw") return notice.text ?? ""
  if (notice.kind === "test") return ["## 📋 富文本测试", "", `**${notice.title ?? ""}**`].join("\n")
  if (notice.kind === "due") {
    const head = `## ⏰ ${notice.title ?? ""}`
    const it = items[0]
    if (!it) return head
    const tail = meta(it)
    return [head, "", `**${it.title}**`, "", tail].filter((line) => line !== undefined).join("\n").trim()
  }
  if (notice.kind === "new") {
    return [`## 📌 ${items.length} 条新事项`, "", ...items.map((it) => `- **${it.title}**${meta(it) ? ` — ${meta(it)}` : ""}`)].join("\n")
  }
  const parts = [`## 📋 ${notice.title ?? ""}`]
  if (items.length) parts.push("", `## 事项 ${items.length} 条`, "", ...items.map((it) => `- **${it.title}**${meta(it) ? ` — ${meta(it)}` : ""}`))
  if (notice.notes?.length) parts.push("", "## 其余动态", "", ...notice.notes.map((note) => `- ${note}`))
  if (notice.gaps?.length) parts.push("", "## 采集缺口", "", ...notice.gaps.map((gap) => `- ${gap}`))
  return parts.join("\n")
}

/** 邮件里的 HTML 版本；raw 通知直接用调用方给的 html。 */
export function html(notice: Notice): string {
  if (notice.kind === "raw") return notice.html ?? ""
  const escape = (text: string) => text.replace(/[<>&]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[ch] ?? ch)
  const items = notice.items ?? []
  if (notice.kind === "test") return `<p><strong>${escape(notice.title ?? "")}</strong></p>`
  const parts: string[] = []
  if (notice.kind === "due") {
    parts.push(`<h2>⏰ ${escape(notice.title ?? "")}</h2>`)
    if (items[0]) {
      parts.push(`<p><strong>${escape(items[0].title)}</strong><br>${escape(meta(items[0]))}</p>`)
    }
  } else if (notice.kind === "new") {
    parts.push(`<h2>📌 ${items.length} 条新事项</h2>`)
    parts.push(`<ul>${items.map((it) => `<li>${escape(it.title)}${meta(it) ? ` — ${escape(meta(it))}` : ""}</li>`).join("")}</ul>`)
  } else {
    parts.push(`<h2>📋 ${escape(notice.title ?? "")}</h2>`)
    if (items.length) {
      parts.push(`<h3>事项 ${items.length} 条</h3>`)
      parts.push(`<ul>${items.map((it) => `<li>${escape(it.title)}${meta(it) ? ` — ${escape(meta(it))}` : ""}</li>`).join("")}</ul>`)
    }
    if (notice.notes?.length) parts.push(`<h3>其余动态</h3><ul>${notice.notes.map((n) => `<li>${escape(n)}</li>`).join("")}</ul>`)
    if (notice.gaps?.length) parts.push(`<h3>采集缺口</h3><ul>${notice.gaps.map((g) => `<li>${escape(g)}</li>`).join("")}</ul>`)
  }
  if (notice.url) parts.push(`<p><a href="${escape(notice.url)}">打开看板</a></p>`)
  return parts.join("\n")
}

export function subjectOf(notice: Notice, fallback: string): string {
  if (notice.kind === "raw") return fallback
  const first = notice.items?.[0]?.title
  if (notice.kind === "due") return `[通知平台] ${first ?? ""} ${notice.title ?? ""}`.trim()
  if (notice.kind === "new") return `[通知平台] ${notice.items?.length ?? 0} 条新事项`
  if (notice.kind === "digest") return `[通知平台] ${notice.title ?? ""} 摘要`.replace(" 摘要 摘要", " 摘要")
  return fallback
}

/** 把外部传进来的 JSON 收成 Notice；认不出的按 raw 处理。 */
export function toNotice(raw: unknown, fallback: { subject: string; text: string; html: string }): Notice {
  if (typeof raw !== "object" || raw === null) {
    return { kind: "raw", subject: fallback.subject, text: fallback.text, html: fallback.html }
  }
  const r = raw as Record<string, unknown>
  const kind = String(r.kind ?? "")
  if (!["due", "new", "digest", "test"].includes(kind)) {
    return { kind: "raw", subject: fallback.subject, text: fallback.text, html: fallback.html }
  }
  const items = Array.isArray(r.items)
    ? r.items.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) return []
        const e = entry as Record<string, unknown>
        const title = String(e.title ?? "").trim()
        if (!title) return []
        return [
          {
            id: typeof e.id === "number" || typeof e.id === "string" ? e.id : undefined,
            title,
            due: e.due == null ? null : String(e.due),
            group: e.group == null ? undefined : String(e.group),
          },
        ]
      })
    : []
  const strings = (value: unknown) => (Array.isArray(value) ? value.map((v) => String(v)).filter(Boolean) : [])
  return {
    kind: kind as Notice["kind"],
    title: r.title == null ? undefined : String(r.title),
    items,
    notes: strings(r.notes),
    gaps: strings(r.gaps),
    url: typeof r.url === "string" ? r.url : undefined,
  }
}
