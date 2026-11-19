"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { requireUser } from "@/lib/guard"
import { db } from "@/lib/db"
import { STATUSES } from "@/lib/labels"
import { submitJob } from "@/lib/tasks"

/** 表单里的 id 只接受正的安全整数：缺失会变成 0、1.5 会让 BigInt 抛错，都得先挡掉。 */
function idOf(formData: FormData, field: string): number | null {
  const value = Number(formData.get(field))
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

export async function setStatus(formData: FormData) {
  await requireUser()
  const id = idOf(formData, "item_id")
  const status = String(formData.get("status"))
  const ok = STATUSES.some((s) => s.key === status)
  if (id === null || !ok) redirect("/")
  await db.items.update({ where: { id: BigInt(id) }, data: { status, updated_at: new Date() } })
  revalidatePath(`/item/${id}`)
  revalidatePath("/")
  redirect(`/item/${id}`)
}

export async function reanalyze(formData: FormData) {
  await requireUser()
  const id = idOf(formData, "item_id")
  if (id === null) redirect("/")
  const jid = await submitJob("item", String(id))
  redirect(`/item/${id}?job=${jid}`)
}

export async function addGroup(formData: FormData) {
  await requireUser()
  const gid = idOf(formData, "gid")
  const note = String(formData.get("note") ?? "")
  if (gid === null) redirect("/groups")
  await db.$executeRaw`
    INSERT INTO groups (id, note) VALUES (${gid}, ${note})
    ON CONFLICT (id) DO UPDATE SET note = EXCLUDED.note, enabled = true`
  const jid = await submitJob("group", String(gid))
  redirect(`/groups?job=${jid}`)
}

export async function syncGroup(formData: FormData) {
  await requireUser()
  const gid = idOf(formData, "gid")
  if (gid === null) redirect("/groups")
  const jid = await submitJob("group", String(gid))
  redirect(`/groups?job=${jid}`)
}

export async function toggleGroup(formData: FormData) {
  await requireUser()
  const gid = idOf(formData, "gid")
  if (gid === null) redirect("/groups")
  const rows = await db.$queryRaw<Array<{ enabled: boolean }>>`
    UPDATE groups SET enabled = NOT enabled WHERE id = ${gid} RETURNING enabled`
  const on = rows[0]?.enabled
  await submitJob("whitelist")
  revalidatePath("/groups")
  redirect(`/groups?msg=${encodeURIComponent(`${gid} 已${on ? "启用" : "停用"}`)}`)
}
