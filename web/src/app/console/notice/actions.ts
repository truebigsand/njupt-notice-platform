"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { requireUser } from "@/lib/guard"
import { noticeDb } from "@/lib/db"
import { submitJob } from "@/lib/notice"

export async function expireOverdue() {
  await requireUser()
  const n = await noticeDb.$executeRaw`
    UPDATE items SET status = 'expired', updated_at = now() WHERE status = 'new' AND due_at < now()`
  revalidatePath("/console/notice")
  revalidatePath("/")
  redirect(`/console/notice?msg=${encodeURIComponent(`${n} 条已标记为过期`)}`)
}

export async function flushNow() {
  await requireUser()
  const jid = await submitJob("flush")
  redirect(`/console/notice?job=${jid}`)
}

export async function pullHistory(formData: FormData) {
  await requireUser()
  const days = Number(formData.get("days") ?? 3) || 3
  const jid = await submitJob("history", String(days))
  redirect(`/console/notice?job=${jid}`)
}
