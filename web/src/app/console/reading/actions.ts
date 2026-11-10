"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { saveLocal } from "@/lib/config"
import { requireUser } from "@/lib/guard"
import { submitJob } from "@/lib/notice"

export async function saveReading(formData: FormData) {
  await requireUser()
  const sendAt = String(formData.get("send_at") ?? "18:30").trim() || "18:30"
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(sendAt)) {
    redirect(`/console/reading?msg=${encodeURIComponent("发送时间要写成 HH:MM，例如 18:30")}`)
  }
  const sections = String(formData.get("sections") ?? "").trim()
  const out = await saveLocal({ "reading.send_at": sendAt, "reading.sections": sections })
  revalidatePath("/console/reading")
  redirect(`/console/reading?msg=${encodeURIComponent(`已保存 ${out.changed.length} 项`)}`)
}

/** 只挑不写：任务交给 worker，页面拿 id 轮询结果。 */
export async function previewReading(): Promise<{ jid: number }> {
  await requireUser()
  return { jid: await submitJob("reading.preview", "", "worker") }
}

export async function sendReadingNow() {
  await requireUser()
  await submitJob("reading.send", "", "worker")
  revalidatePath("/console/reading")
  redirect(`/console/reading?msg=${encodeURIComponent("已下发，正在执行…")}`)
}

export async function sendReadingUrl(formData: FormData) {
  await requireUser()
  const url = String(formData.get("url") ?? "").trim()
  if (!url) redirect(`/console/reading?msg=${encodeURIComponent("请先填链接")}`)
  await submitJob("reading.url", url, "worker")
  revalidatePath("/console/reading")
  redirect(`/console/reading?msg=${encodeURIComponent("已下发，正在执行…")}`)
}
