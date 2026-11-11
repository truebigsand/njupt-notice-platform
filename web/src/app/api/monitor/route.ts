import { NextResponse } from "next/server"

import { db } from "@/lib/db"
import { internalAuthorized } from "@/lib/internal"

type Target = { name?: string; ok?: boolean; note?: string; since?: number | string | null }

export async function POST(request: Request) {
  if (!internalAuthorized(request)) {
    return NextResponse.json({ ok: false, error: "未授权" }, { status: 401 })
  }

  const body = (await request.json().catch(() => ({}))) as { targets?: Target[]; partial?: boolean }
  const names: string[] = []

  for (const target of body.targets ?? []) {
    const name = String(target.name ?? "").trim()
    if (!name) continue
    names.push(name)
    const since = target.since == null ? null : typeof target.since === "number" ? new Date(target.since * 1000) : new Date(target.since)
    const valid = since && Number.isFinite(since.getTime()) ? since : null
    await db.monitor_status.upsert({
      where: { name },
      create: { name, ok: Boolean(target.ok), note: String(target.note ?? "").slice(0, 200), since: valid, checked_at: new Date() },
      update: { ok: Boolean(target.ok), note: String(target.note ?? "").slice(0, 200), since: valid, checked_at: new Date() },
    })
  }

  // 默认把没上报的项当成已经消失；上报方只负责其中一部分时带 partial，别去动别人的记录
  if (names.length && !body.partial) {
    await db.monitor_status.deleteMany({ where: { name: { notIn: names } } })
  }

  const total = await db.monitor_status.count()
  return NextResponse.json({ ok: true, count: names.length, total })
}
