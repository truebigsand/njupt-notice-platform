"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { requireUser } from "@/lib/guard"
import { submitJob } from "@/lib/tasks"
import { expireOverdue as markOverdue } from "@/lib/queries/items"

export async function expireOverdue() {
  await requireUser()
  // 条件与页面上显示的条数同源，两者都在 queries/items，不会各写一套
  const n = await markOverdue()
  revalidatePath("/console/pushes")
  revalidatePath("/")
  redirect(`/console/pushes?msg=${encodeURIComponent(`${n} 条已标记为过期`)}`)
}

export async function flushNow() {
  await requireUser()
  const jid = await submitJob("flush")
  redirect(`/console/pushes?job=${jid}`)
}

export async function pullHistory(formData: FormData) {
  await requireUser()
  const days = Number(formData.get("days") ?? 3) || 3
  const jid = await submitJob("history", String(days))
  redirect(`/console/pushes?job=${jid}`)
}
