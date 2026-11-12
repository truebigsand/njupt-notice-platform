"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { requireUser } from "@/lib/guard"
import { db } from "@/lib/db"
import { submitJob } from "@/lib/notice"

export async function expireOverdue() {
  await requireUser()
  // 和页面上显示的条数用同一套条件：停用群的事项不进列表，也不该被这个按钮改掉
  const n = await db.$executeRaw`
    UPDATE items SET status = 'expired', updated_at = now()
    WHERE status = 'new' AND due_at < now()
      AND NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = items.group_id AND NOT g.enabled)`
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
