"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { saveLocal } from "@/lib/config"
import { requireUser } from "@/lib/guard"
import { runJob } from "@/lib/jobs"

export type PreviewResult = {
  ok: boolean
  note?: string
  title?: string
  section?: string
  words?: number
  url?: string
  subject?: string
  published?: string
  body?: string
}

export async function saveReading(formData: FormData) {
  await requireUser()
  const sendAt = String(formData.get("send_at") ?? "18:30").trim() || "18:30"
  const sections = String(formData.get("sections") ?? "").trim()
  const out = await saveLocal({ "reading.send_at": sendAt, "reading.sections": sections })
  revalidatePath("/console/reading")
  redirect(`/console/reading?msg=${encodeURIComponent(`已保存 ${out.changed.length} 项`)}`)
}

/** 只挑不写：把正文一起返回，页面上直接看这篇长什么样。 */
export async function previewReading(): Promise<PreviewResult> {
  await requireUser()
  const res = await runJob("reading", ["--preview"])
  const article = (res.article ?? null) as Record<string, unknown> | null
  if (!article) {
    return { ok: false, note: String(res.note ?? "没有可用候选，可能都推过了，或抓取失败") }
  }
  return {
    ok: true,
    title: String(article.title ?? ""),
    section: String(article.section ?? ""),
    words: Number(article.words ?? 0),
    url: String(article.url ?? ""),
    subject: String(article.subject ?? ""),
    published: String(article.published_at ?? ""),
    body: String(res.body ?? ""),
  }
}

export async function sendReadingNow() {
  await requireUser()
  const res = await runJob("reading", ["--send"])
  const article = (res.article ?? null) as Record<string, unknown> | null
  const what = article ? String(article.title ?? "") : "无候选"
  const text = res.ok ? `已发送（${what}）` : `失败：${res.note ?? "未知原因"}（${what}）`
  revalidatePath("/console/reading")
  redirect(`/console/reading?msg=${encodeURIComponent(text)}`)
}

export async function sendReadingUrl(formData: FormData) {
  await requireUser()
  const url = String(formData.get("url") ?? "").trim()
  if (!url) redirect(`/console/reading?msg=${encodeURIComponent("请先填链接")}`)
  const res = await runJob("reading", ["--url", url])
  const article = (res.article ?? null) as Record<string, unknown> | null
  const what = article ? String(article.title ?? url) : url
  const text = res.ok ? `已发送（${what}）` : `未发送：${res.note ?? "未知原因"}（${what}）`
  revalidatePath("/console/reading")
  redirect(`/console/reading?msg=${encodeURIComponent(text)}`)
}
