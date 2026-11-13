import { NextResponse } from "next/server"

import { notify } from "@/lib/channels"
import { internalAuthorized } from "@/lib/internal"

type Payload = {
  subject?: string
  text?: string
  html?: string
  qq?: boolean
  mail?: boolean
  kind?: string
  markdown?: string
  button?: { label?: string; url?: string }
}

/** 按钮只接受 https 地址，label 限 10 字（平台上限），不合格就当没传。 */
function button(raw: Payload["button"]): { label: string; url: string } | undefined {
  const url = String(raw?.url ?? "").trim()
  if (!url.startsWith("https://")) return undefined
  const label = String(raw?.label ?? "").trim().slice(0, 10) || "打开看板"
  return { label, url }
}

export async function POST(request: Request) {
  if (!internalAuthorized(request)) {
    return NextResponse.json({ ok: false, error: "未授权" }, { status: 401 })
  }

  const body = (await request.json().catch(() => ({}))) as Payload
  const result = await notify(String(body.subject ?? "通知"), String(body.text ?? ""), {
    html: String(body.html ?? ""),
    qq: Boolean(body.qq),
    mail: Boolean(body.mail),
    kind: String(body.kind ?? "console"),
    markdown: String(body.markdown ?? ""),
    button: button(body.button),
  })

  const channels: Record<string, { ok: boolean; note: string }> = {}
  for (const [name, [ok, note]] of Object.entries(result)) {
    channels[name] = { ok, note }
  }

  return NextResponse.json({ ok: Object.values(channels).every((item) => item.ok) && Object.keys(channels).length > 0, channels })
}
