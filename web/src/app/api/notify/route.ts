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
  /** 结构化内容：due / new / digest / test，渲染交给各通道 */
  notice?: unknown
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
    notice: body.notice,
  })

  const channels: Record<string, { ok: boolean; note: string }> = {}
  for (const [name, [ok, note]] of Object.entries(result)) {
    channels[name] = { ok, note }
  }

  return NextResponse.json({ ok: Object.values(channels).every((item) => item.ok) && Object.keys(channels).length > 0, channels })
}
