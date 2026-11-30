/** 通知内容与三种呈现：每个通道自己选一种（纯文本 / Markdown / HTML），渲染与发送都在通道实现里。 */

const TZ = "Asia/Shanghai"

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif"
const KICKER = "margin:0 0 8px;font-size:12px;letter-spacing:.14em;color:#8b949e"
const TITLE = "margin:0 0 16px;font-size:22px;line-height:1.45;font-weight:700"
const H2 = "margin:22px 0 10px;font-size:14px;letter-spacing:.04em;color:#57606a"
const LIST = "margin:0;padding-left:20px;color:#1f2328"
const HR = "border:0;border-top:1px solid #dfe3e8;margin:22px 0"
const RULE = "─".repeat(18)

/** 读报这类长文用块表达内容，版式仍由这里的渲染器决定。 */
export type NoticeBlock =
  | { type: "lead"; text: string }
  | { type: "para"; text: string }
  | { type: "quote"; text: string }
  | { type: "image"; src: string }

export type NoticeSection = { label?: string; blocks: NoticeBlock[] }

/** 邮件统一外壳：浅灰底、白卡片、统一字体与行高。 */
function shell(body: string): string {
  return `<div style="margin:0;padding:24px 12px;background:#f5f6f8"><div style="max-width:680px;margin:0 auto;padding:30px 28px;background:#ffffff;border:1px solid #dfe3e8;border-radius:10px;font:16px/1.75 ${FONT};color:#1f2328">${body}</div></div>`
}

export type NoticeItem = {
  id?: number | string
  title: string
  /** ISO 时间串，渲染时按东八区格式化 */
  due?: string | null
  group?: string
  /** 只给 QQ 机器人算按钮用，正文不渲染 */
  status?: string
}

export type Notice = {
  kind: "due" | "new" | "digest" | "test" | "reading" | "raw"
  /** due: 还有多少时间；digest: 日期；test: 测试正文 */
  title?: string
  /** 抬头小字（读报的板块 · 日期 · 词数） */
  kicker?: string
  /** 封面图，放在标题与正文之间 */
  cover?: string
  items?: NoticeItem[]
  notes?: string[]
  gaps?: string[]
  /** 长文内容块（读报） */
  sections?: NoticeSection[]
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
  if (notice.kind === "reading") {
    const lines = [notice.title ?? "", notice.kicker ?? "", notice.url ?? "", "", RULE, ""]
    for (const section of notice.sections ?? []) {
      if (section.label) lines.push(section.label, "")
      for (const block of section.blocks) {
        if (block.type === "image") continue
        lines.push(block.type === "quote" ? `评论：${block.text}` : block.text, "")
      }
      lines.push(RULE, "")
    }
    if (notice.url) lines.push(`原文：${notice.url}`)
    return lines.join("\n").replace(/\n{3,}/g, "\n\n")
  }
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
  if (notice.kind === "reading") {
    const lines = [`## ${notice.title ?? ""}`, "", notice.kicker ?? ""]
    for (const section of notice.sections ?? []) {
      if (section.label) lines.push("", `### ${section.label}`)
      for (const block of section.blocks) {
        if (block.type === "image") continue
        lines.push("", block.type === "quote" ? `> ${block.text}` : block.text)
      }
    }
    return lines.join("\n")
  }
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
  // 属性值也要转义：src / href 里出现一个引号就能跳出属性
  const escape = (text: string) =>
    text.replace(/[<>&"']/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch)
  const items = notice.items ?? []
  if (notice.kind === "reading") {
    const parts: string[] = []
    if (notice.kicker) parts.push(`<div style="font-size:12px;letter-spacing:.12em;color:#8b949e">${escape(notice.kicker)}</div>`)
    parts.push(`<h1 style="${TITLE}">${escape(notice.title ?? "")}</h1>`)
    if (notice.cover) {
      parts.push(`<p style="margin:0 0 20px"><img src="${escape(notice.cover)}" alt="" style="max-width:100%;border-radius:8px;display:block"></p>`)
    }
    for (const section of notice.sections ?? []) {
      parts.push(`<hr style="${HR}">`)
      if (section.label) {
        parts.push(`<div style="margin:0 0 10px;font-size:12px;letter-spacing:.14em;color:#8b949e">${escape(section.label)}</div>`)
      }
      for (const block of section.blocks) {
        if (block.type === "lead") {
          parts.push(`<p style="margin:0 0 12px;font-size:17px;font-weight:600;line-height:1.65">${escape(block.text)}</p>`)
        } else if (block.type === "quote") {
          parts.push(`<p style="margin:0;padding:10px 14px;border-left:3px solid #d0d7de;background:#f6f8fa;color:#374151">${escape(block.text)}</p>`)
        } else if (block.type === "para") {
          parts.push(`<p style="margin:0 0 14px;color:#374151">${escape(block.text)}</p>`)
        } else if (block.type === "image") {
          parts.push(`<p style="margin:0 0 20px"><img src="${escape(block.src)}" alt="" style="max-width:100%;border-radius:8px;display:block"></p>`)
        }
      }
    }
    if (notice.url) {
      parts.push(`<hr style="${HR}">`)
      const host = notice.url.split("//")[1]?.split("/")[0] ?? notice.url
      parts.push(`<p style="margin:0;font-size:13px;color:#8b949e">原文 <a href="${escape(notice.url)}" style="color:#2563eb;text-decoration:none">${escape(host)}</a></p>`)
    }
    return shell(parts.join("\n"))
  }
  if (notice.kind === "test") return shell(`<p style="margin:0"><strong>${escape(notice.title ?? "")}</strong></p>`)
  const parts: string[] = []
  if (notice.kind === "due") {
    parts.push(`<div style="${KICKER}">到期提醒</div>`)
    parts.push(`<h1 style="${TITLE}">⏰ ${escape(notice.title ?? "")}</h1>`)
    if (items[0]) {
      parts.push(`<p style="margin:0 0 10px;font-size:17px;font-weight:600">${escape(items[0].title)}</p>`)
      parts.push(`<p style="margin:0;color:#57606a;font-size:14px">${escape(meta(items[0]))}</p>`)
    }
  } else if (notice.kind === "new") {
    parts.push(`<h1 style="${TITLE}">📌 ${items.length} 条新事项</h1>`)
    parts.push(`<ul style="${LIST}">${items.map((it) => `<li style="margin:0 0 8px">${escape(it.title)}${meta(it) ? ` <span style="color:#8b949e;font-size:14px">— ${escape(meta(it))}</span>` : ""}</li>`).join("")}</ul>`)
  } else {
    parts.push(`<h1 style="${TITLE}">📋 ${escape(notice.title ?? "")}</h1>`)
    if (items.length) {
      parts.push(`<h2 style="${H2}">事项 ${items.length} 条</h2>`)
      parts.push(`<ul style="${LIST}">${items.map((it) => `<li style="margin:0 0 8px">${escape(it.title)}${meta(it) ? ` <span style="color:#8b949e;font-size:14px">— ${escape(meta(it))}</span>` : ""}</li>`).join("")}</ul>`)
    }
    if (notice.notes?.length) {
      parts.push(`<h2 style="${H2}">其余动态</h2>`)
      parts.push(`<ul style="${LIST}">${notice.notes.map((n) => `<li style="margin:0 0 8px">${escape(n)}</li>`).join("")}</ul>`)
    }
    if (notice.gaps?.length) {
      parts.push(`<h2 style="${H2}">采集缺口</h2>`)
      parts.push(`<ul style="${LIST}">${notice.gaps.map((g) => `<li style="margin:0 0 8px">${escape(g)}</li>`).join("")}</ul>`)
    }
  }
  if (notice.url) {
    parts.push(`<hr style="${HR}">`)
    parts.push(`<p style="margin:0"><a href="${escape(notice.url)}" style="color:#2563eb;text-decoration:none">打开看板</a></p>`)
  }
  return shell(parts.join("\n"))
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
