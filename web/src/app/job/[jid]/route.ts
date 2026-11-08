import { NextResponse } from "next/server"

import { auth } from "@/auth"
import { jobState } from "@/lib/notice"

export async function GET(_request: Request, ctx: { params: Promise<{ jid: string }> }) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: "未登录" }, { status: 401 })

  const { jid } = await ctx.params
  const id = Number(jid)
  if (!Number.isFinite(id)) return NextResponse.json({ error: "任务不存在" }, { status: 404 })

  const row = await jobState(id)
  if (!row) return NextResponse.json({ error: "任务不存在" }, { status: 404 })
  return NextResponse.json({ state: row.state, result: row.result })
}
