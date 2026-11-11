import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

import { parse } from "smol-toml"

import { db } from "./db"

type Rec = Record<string, unknown>

function configDir(): string {
  return process.env.NJUPT_CONFIG_DIR || path.join(process.cwd(), "config")
}

function readToml(file: string): Rec {
  if (!existsSync(file)) return {}
  try {
    return parse(readFileSync(file, "utf8")) as Rec
  } catch (err) {
    console.error(`[config] 解析失败 ${file}`, err)
    return {}
  }
}

const DEFAULTS = readToml(path.join(configDir(), "config.toml"))

const NUMERIC_KEYS = new Set(["channels.smtp_port", "channels.qq_default_uin"])
const LIST_KEYS = new Set(["reading.sections"])

let overrides: Record<string, string> = {}
let loadedAt = 0
let inFlight: Promise<void> | null = null

function coerce(key: string, raw: string): unknown {
  if (LIST_KEYS.has(key)) return raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
  if (NUMERIC_KEYS.has(key)) {
    const n = Number(raw)
    return Number.isFinite(n) ? n : 0
  }
  return raw
}

function apply(target: Rec, key: string, value: unknown): void {
  const dot = key.indexOf(".")
  if (dot < 0) return
  const section = key.slice(0, dot)
  const bag = (target[section] as Rec | undefined) ?? {}
  bag[key.slice(dot + 1)] = value
  target[section] = bag
}

/** config.toml 的默认值叠上 settings 里的覆盖值；两层扁平结构足够 */
function merged(): Rec {
  const cfg: Rec = {}
  for (const [key, value] of Object.entries(DEFAULTS)) {
    cfg[key] = typeof value === "object" && value !== null && !Array.isArray(value) ? { ...(value as Rec) } : value
  }
  for (const [key, value] of Object.entries(overrides)) apply(cfg, key, coerce(key, value))
  return cfg
}

/** 从 settings 拉覆盖值；单飞，失败时保留上一份 */
async function load(): Promise<void> {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      const rows = await db.settings.findMany()
      overrides = Object.fromEntries(rows.map((row) => [row.key, row.value]))
      loadedAt = Date.now()
    } catch (err) {
      console.error("[config] 读取 settings 失败", err)
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

/** 渲染前调用：fresh=true 时按需重读（1 秒内已读过就跳过，避免每次渲染都打一次库） */
export async function ready(fresh = false): Promise<void> {
  if (!loadedAt || (fresh && Date.now() - loadedAt > 1000)) await load()
}

setInterval(() => void load(), 5000).unref()

export function section(name: string): Rec {
  const value = merged()[name]
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : {}
}

export function editable(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const sec of ["channels", "reading"]) {
    for (const [key, value] of Object.entries(section(sec))) {
      out[`${sec}.${key}`] = Array.isArray(value) ? value.join(", ") : value == null ? "" : String(value)
    }
  }
  return out
}

/** 写回 settings：一次事务内批量 upsert，成功后再更新本进程缓存 */
export async function saveLocal(updates: Record<string, string>): Promise<{ changed: string[] }> {
  const entries = Object.entries(updates)
  if (entries.length === 0) return { changed: [] }
  const changed = entries.filter(([key, value]) => (overrides[key] ?? "") !== value).map(([key]) => key)
  await db.$transaction(
    entries.map(([key, value]) =>
      db.settings.upsert({ where: { key }, create: { key, value }, update: { value } }),
    ),
  )
  for (const [key, value] of entries) overrides[key] = value
  loadedAt = Date.now()
  return { changed }
}
