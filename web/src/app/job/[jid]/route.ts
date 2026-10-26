import { NextResponse } from "next/server"

import { jobState } from "@/lib/notice"

export async function GET(_request: Request, ctx: { params: Promise<{ jid: string }> }) {
  const { jid } = await ctx.params
  const id = Number(jid)
  if (!Number.isFinite(id)) return NextResponse.json({ error: "任务不存在" }, { status: 404 })

  const row = await jobState(id)
  if (!row) return NextResponse.json({ error: "任务不存在" }, { status: 404 })
  return NextResponse.json({ state: row.state, result: row.result })
}
