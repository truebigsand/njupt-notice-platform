"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { requireUser } from "@/lib/guard"
import { noticeDb } from "@/lib/db"
import { submitJob } from "@/lib/notice"

export async function setStatus(formData: FormData) {
  await requireUser()
  const id = Number(formData.get("item_id"))
  const status = String(formData.get("status"))
  if (!Number.isFinite(id) || !status) redirect("/")
  await noticeDb.items.update({ where: { id: BigInt(id) }, data: { status, updated_at: new Date() } })
  revalidatePath(`/item/${id}`)
  revalidatePath("/")
  redirect(`/item/${id}`)
}

export async function reanalyze(formData: FormData) {
  await requireUser()
  const id = Number(formData.get("item_id"))
  const jid = await submitJob("item", String(id))
  redirect(`/item/${id}?job=${jid}`)
}

export async function addGroup(formData: FormData) {
  await requireUser()
  const gid = Number(formData.get("gid"))
  const note = String(formData.get("note") ?? "")
  if (!Number.isFinite(gid) || gid <= 0) redirect("/groups")
  await noticeDb.$executeRaw`
    INSERT INTO groups (id, note) VALUES (${gid}, ${note})
    ON CONFLICT (id) DO UPDATE SET note = EXCLUDED.note, enabled = true`
  const jid = await submitJob("group", String(gid))
  redirect(`/groups?job=${jid}`)
}

export async function syncGroup(formData: FormData) {
  await requireUser()
  const gid = Number(formData.get("gid"))
  const jid = await submitJob("group", String(gid))
  redirect(`/groups?job=${jid}`)
}

export async function toggleGroup(formData: FormData) {
  await requireUser()
  const gid = Number(formData.get("gid"))
  const rows = await noticeDb.$queryRaw<Array<{ enabled: boolean }>>`
    UPDATE groups SET enabled = NOT enabled WHERE id = ${gid} RETURNING enabled`
  const on = rows[0]?.enabled
  await submitJob("whitelist")
  revalidatePath("/groups")
  redirect(`/groups?msg=${encodeURIComponent(`${gid} 已${on ? "启用" : "停用"}`)}`)
}

export async function expireOverdue() {
  await requireUser()
  const n = await noticeDb.$executeRaw`
    UPDATE items SET status = 'expired', updated_at = now() WHERE status = 'new' AND due_at < now()`
  revalidatePath("/maintain")
  redirect(`/maintain?msg=${encodeURIComponent(`${n} 条已标记为过期`)}`)
}

export async function flushNow() {
  await requireUser()
  const jid = await submitJob("flush")
  redirect(`/maintain?job=${jid}`)
}

export async function pullHistory(formData: FormData) {
  await requireUser()
  const days = Number(formData.get("days") ?? 3) || 3
  const jid = await submitJob("history", String(days))
  redirect(`/maintain?job=${jid}`)
}
