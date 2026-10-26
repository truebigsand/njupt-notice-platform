"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { saveLocal } from "@/lib/config"
import { requireUser } from "@/lib/guard"
import { runJob } from "@/lib/jobs"

export async function saveReading(formData: FormData) {
  await requireUser()
  const sendAt = String(formData.get("send_at") ?? "18:30").trim() || "18:30"
  const sections = String(formData.get("sections") ?? "").trim()
  const out = saveLocal({ "reading.send_at": sendAt, "reading.sections": sections })
  revalidatePath("/console/reading")
  redirect(`/console/reading?msg=${encodeURIComponent(`已保存 ${out.changed.length} 项`)}`)
}

export async function previewReading() {
  await requireUser()
  const res = await runJob("reading", ["--preview"])
  const article = (res.article ?? null) as Record<string, unknown> | null
  const text = article
    ? `预览（未发送、未记录）：${article.title}｜${article.section}｜${article.words} 词｜${article.url}`
    : `没有可用候选：${res.note ?? "可能都推过了，或抓取失败"}`
  redirect(`/console/reading?msg=${encodeURIComponent(text)}`)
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
