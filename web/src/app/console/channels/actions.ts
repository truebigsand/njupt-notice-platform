"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { testItem } from "@/lib/channels"
import { loadItems, newItem, saveItems } from "@/lib/channels/store"
import { defOf, type ChannelType } from "@/lib/channels/types"
import { section } from "@/lib/config"
import { db } from "@/lib/db"
import { requireUser } from "@/lib/guard"

function back(msg: string): never {
  revalidatePath("/console/channels")
  redirect(`/console/channels?msg=${encodeURIComponent(msg)}`)
}

function open(id: string, msg: string): never {
  revalidatePath("/console/channels")
  redirect(`/console/channels?edit=${encodeURIComponent(id)}&msg=${encodeURIComponent(msg)}`)
}

export async function addChannel(formData: FormData) {
  await requireUser()
  const type = String(formData.get("type") ?? "") as ChannelType
  const def = defOf(type)
  if (!def) back("未知的通道类型")
  const items = await loadItems()
  const item = newItem(type)
  items.push(item)
  await saveItems(items)
  open(item.id, `已添加 ${def.label}，补上字段后保存`)
}

export async function saveChannel(formData: FormData) {
  await requireUser()
  const id = String(formData.get("id") ?? "")
  const items = await loadItems()
  const item = items.find((entry) => entry.id === id)
  if (!item) back("通道不存在")
  const def = defOf(item.type)
  if (!def) back("通道类型无法识别")

  item.name = String(formData.get("name") ?? "").trim() || item.id
  item.enabled = formData.get("enabled") === "on"
  item.mode = formData.get("mode") === "fallback" ? "fallback" : "always"
  for (const field of def.fields) {
    if (!formData.has(field.key)) continue
    const value = String(formData.get(field.key) ?? "").trim()
    if (field.secret && value === "") continue // 留空＝保留原值
    item.config[field.key] = value
  }
  await saveItems(items)
  back(`已保存 ${item.name}`)
}

export async function deleteChannel(formData: FormData) {
  await requireUser()
  const id = String(formData.get("id") ?? "")
  const items = await loadItems()
  const rest = items.filter((entry) => entry.id !== id)
  if (rest.length === items.length) back("通道不存在")
  await saveItems(rest)
  back("已删除通道")
}

export async function moveChannel(formData: FormData) {
  await requireUser()
  const id = String(formData.get("id") ?? "")
  const delta = Number(formData.get("delta") ?? 0)
  const items = await loadItems()
  const from = items.findIndex((entry) => entry.id === id)
  const to = from + delta
  if (from < 0 || to < 0 || to >= items.length) back("已经在头/尾了")
  const [item] = items.splice(from, 1)
  items.splice(to, 0, item)
  await saveItems(items)
  back("已调整顺序")
}

export async function testChannel(formData: FormData) {
  await requireUser()
  const which = String(formData.get("which") ?? "all")
  const text = String(formData.get("text") ?? "").trim()
  const stamp = new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
  const body = text || `NJUPT 控制台 · 通道测试 ${stamp}`
  const items = await loadItems()
  const targets = which === "all" ? items.filter((item) => item.enabled) : items.filter((item) => item.id === which)
  if (!targets.length) back("没有可测的通道")

  // 测试走和真实提醒同一条渲染链路：各通道自己决定排版与是否带按钮
  const board = String(section("notify").board_url ?? "").trim()
  const notice = { kind: "test" as const, title: body, url: board || undefined }

  const parts: string[] = []
  for (const item of targets) {
    const [ok, note] = await testItem(item.id, { notice, kind: "console" })
    await db.channel_tests.create({ data: { channel: item.id, ok, note: note.slice(0, 300) } })
    parts.push(`${item.name || item.id}=${ok ? "成功" : `失败: ${note}`}`)
  }
  back(parts.join("；"))
}
