import { NextResponse } from "next/server"

import { db } from "@/lib/db"

function authorized(request: Request): boolean {
  const token = process.env.INTERNAL_TOKEN ?? ""
  return Boolean(token) && request.headers.get("x-internal-token") === token
}

type Target = { name?: string; ok?: boolean; note?: string; since?: number | string | null }

export async function POST(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: "未授权" }, { status: 401 })
  }

  const body = (await request.json().catch(() => ({}))) as { targets?: Target[] }
  const names: string[] = []

  for (const target of body.targets ?? []) {
    const name = String(target.name ?? "").trim()
    if (!name) continue
    names.push(name)
    const since = target.since == null ? null : typeof target.since === "number" ? new Date(target.since * 1000) : new Date(target.since)
    await db.monitor_status.upsert({
      where: { name },
      create: { name, ok: Boolean(target.ok), note: String(target.note ?? "").slice(0, 200), since, checked_at: new Date() },
      update: { ok: Boolean(target.ok), note: String(target.note ?? "").slice(0, 200), since, checked_at: new Date() },
    })
  }

  if (names.length) {
    await db.monitor_status.deleteMany({ where: { name: { notIn: names } } })
  }

  const total = await db.monitor_status.count()
  return NextResponse.json({ ok: true, count: names.length, total })
}
