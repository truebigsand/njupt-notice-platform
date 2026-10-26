import { NextResponse } from "next/server"

import { notify } from "@/lib/channels"

function authorized(request: Request): boolean {
  const token = process.env.INTERNAL_TOKEN ?? ""
  return Boolean(token) && request.headers.get("x-internal-token") === token
}

type Payload = {
  subject?: string
  text?: string
  html?: string
  qq?: boolean
  mail?: boolean
  uin?: number | string
  kind?: string
}

export async function POST(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: "未授权" }, { status: 401 })
  }

  const body = (await request.json().catch(() => ({}))) as Payload
  const result = await notify(String(body.subject ?? "通知"), String(body.text ?? ""), {
    html: String(body.html ?? ""),
    qq: Boolean(body.qq),
    mail: Boolean(body.mail),
    uin: body.uin,
    kind: String(body.kind ?? "console"),
  })

  const channels: Record<string, { ok: boolean; note: string }> = {}
  for (const [name, [ok, note]] of Object.entries(result)) {
    channels[name] = { ok, note }
  }

  return NextResponse.json({ ok: Object.values(channels).every((item) => item.ok) && Object.keys(channels).length > 0, channels })
}
