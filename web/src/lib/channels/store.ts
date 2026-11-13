/** 通道列表的存取：整张列表存在 settings 的一个键里，读写都走那份配置，不另起缓存。 */

import { saveLocal } from "../config"
import { db } from "../db"
import { DEFS, type ChannelType, type Mode } from "./types"

export type Item = {
  id: string
  type: ChannelType
  name: string
  enabled: boolean
  mode: Mode
  config: Record<string, string>
}

export const KEY = "channels.items"

function parse(raw: string): Item[] {
  let list: unknown
  try {
    list = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  return list.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return []
    const e = entry as Record<string, unknown>
    const type = String(e.type ?? "")
    const def = DEFS[type as ChannelType]
    if (!def) return []
    const raw = typeof e.config === "object" && e.config !== null ? (e.config as Record<string, unknown>) : {}
    return [
      {
        id: String(e.id ?? `${type}-${Date.now().toString(36)}`),
        type: type as ChannelType,
        name: String(e.name ?? def.label),
        enabled: e.enabled !== false,
        mode: (e.mode === "fallback" ? "fallback" : "always") as Mode,
        config: Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, String(v ?? "")])),
      },
    ]
  })
}

/** 旧版平铺键迁成列表项：按当时的 qq_transport 还原「谁在发、谁是兜底」。 */
async function migrate(): Promise<Item[]> {
  const rows = await db.settings.findMany({ where: { key: { startsWith: "channels." } } })
  const kv: Record<string, string> = {}
  for (const row of rows) {
    const key = row.key.slice("channels.".length)
    if (key !== "items") kv[key] = row.value
  }
  const get = (...keys: string[]) => keys.map((k) => (kv[k] ?? "").trim()).find(Boolean) ?? ""
  const transport = (kv.qq_transport ?? "bot").trim().toLowerCase()

  const items: Item[] = []
  if (get("smtp_host") || get("smtp_user")) {
    items.push({
      id: "smtp-legacy",
      type: "smtp",
      name: "邮件",
      enabled: true,
      mode: "always",
      config: {
        host: get("smtp_host"),
        port: get("smtp_port") || "587",
        ssl: get("smtp_ssl") || "false",
        user: get("smtp_user"),
        password: kv.smtp_password ?? "",
        to: get("smtp_to"),
        from_name: get("from_name"),
        from_name_notice: get("from_name_notice"),
        from_name_reading: get("from_name_reading"),
      },
    })
  }
  if (get("qqbot_appid") && get("qqbot_app_secret")) {
    items.push({
      id: "qqbot-legacy",
      type: "qqbot",
      name: "QQ 官方机器人",
      enabled: transport !== "onebot",
      mode: "always",
      config: {
        appid: get("qqbot_appid"),
        app_secret: kv.qqbot_app_secret ?? "",
        openid: get("qqbot_openid"),
      },
    })
  }
  if (get("qq_url")) {
    items.push({
      id: "onebot-legacy",
      type: "onebot",
      name: "QQ OneBot",
      enabled: transport === "onebot" || transport === "auto",
      mode: transport === "onebot" ? "always" : "fallback",
      config: {
        url: get("qq_url"),
        token: kv.qq_token ?? "",
        default_uin: get("qq_default_uin"),
      },
    })
  }
  return items
}

export async function loadItems(): Promise<Item[]> {
  const row = await db.settings.findUnique({ where: { key: KEY } })
  if (row?.value) return parse(row.value)
  const items = await migrate()
  if (items.length) {
    await saveItems(items)
    console.log(`[channels] 已把旧配置迁成 ${items.length} 条通道`)
  }
  return items
}

export async function saveItems(items: Item[]): Promise<void> {
  await saveLocal({ [KEY]: JSON.stringify(items) })
}

/** 改一条通道的若干字段，其余保持不动。 */
export async function patchItem(id: string, patch: Record<string, string>): Promise<void> {
  const items = await loadItems()
  const item = items.find((entry) => entry.id === id)
  if (!item) return
  item.config = { ...item.config, ...patch }
  await saveItems(items)
}

export function newItem(type: ChannelType): Item {
  return {
    id: `${type}-${Date.now().toString(36)}`,
    type,
    name: DEFS[type].label,
    enabled: true,
    mode: "always",
    config: {},
  }
}
