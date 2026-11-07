"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { db } from "@/lib/db"
import { nameFor, notify } from "@/lib/channels"
import { editable, ready, saveLocal } from "@/lib/config"
import { requireUser } from "@/lib/guard"

const CHANNEL_KEYS = [
  "smtp_host",
  "smtp_port",
  "smtp_ssl",
  "smtp_user",
  "smtp_password",
  "smtp_to",
  "from_name",
  "from_name_notice",
  "from_name_reading",
  "qq_url",
  "qq_token",
  "qq_default_uin",
] as const

const SECRET_SUFFIX = ["password", "token"]

function isSecret(key: string) {
  return SECRET_SUFFIX.some((suffix) => key.endsWith(suffix))
}

export async function saveChannels(formData: FormData) {
  await requireUser()
  const updates: Record<string, string> = {}
  for (const key of CHANNEL_KEYS) {
    if (!formData.has(key)) continue
    const value = String(formData.get(key) ?? "").trim()
    if (isSecret(key) && value === "") continue
    updates[`channels.${key}`] = value
  }
  const out = await saveLocal(updates)
  revalidatePath("/console/channels")
  redirect(`/console/channels?msg=${encodeURIComponent(`已保存 ${out.changed.length} 项`)}`)
}

export async function testChannel(formData: FormData) {
  await requireUser()
  const which = String(formData.get("which") ?? "both")
  const text = String(formData.get("text") ?? "").trim()
  const stamp = new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
  const body = text || `NJUPT 控制台 · 通道测试 ${stamp}`
  const parts: string[] = []

  if (which === "qq" || which === "both") {
    const [ok, note] = await import("@/lib/channels").then((m) => m.sendQQ(body))
    await db.channel_tests.create({ data: { channel: "qq", ok, note: note.slice(0, 300) } })
    parts.push(`QQ=${ok ? "成功" : `失败: ${note}`}`)
  }
  if (which === "mail" || which === "both") {
    const [ok, note] = await notify(`[NJUPT 控制台] 通道测试 ${stamp}`, body, {
      mail: true,
      kind: "console",
    }).then((r) => r.mail ?? [false, "未发送"])
    await db.channel_tests.create({ data: { channel: "mail", ok, note: note.slice(0, 300) } })
    parts.push(`邮件=${ok ? "成功" : `失败: ${note}`}`)
  }

  revalidatePath("/console/channels")
  redirect(`/console/channels?msg=${encodeURIComponent(parts.join("；"))}`)
}

export async function currentChannelNames() {
  await ready()
  const conf = editable()
  return { fromName: nameFor("console"), keys: Object.keys(conf) }
}
