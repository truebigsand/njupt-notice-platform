import { readFileSync, writeFileSync } from "node:fs"
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs"
import path from "node:path"

import { parse } from "smol-toml"

type Rec = Record<string, unknown>

function configDir(): string {
  return process.env.NJUPT_CONFIG_DIR || path.join(process.cwd(), "config")
}

function localPath(): string {
  return path.join(configDir(), "config.local.toml")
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

function isRecord(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function merge(base: Rec, over: Rec): void {
  for (const [k, v] of Object.entries(over)) {
    const cur = base[k]
    if (isRecord(v) && isRecord(cur)) merge(cur, v)
    else base[k] = v
  }
}

let cached: Rec | null = null

/** 读 config.toml 并叠加 config.local.toml；保存后清缓存重读。 */
export function effectiveConfig(): Rec {
  if (cached) return cached
  const dir = configDir()
  const cfg = readToml(path.join(dir, "config.toml"))
  merge(cfg, readToml(path.join(dir, "config.local.toml")))
  cached = cfg
  return cfg
}

export function section(name: string): Rec {
  const v = effectiveConfig()[name]
  return isRecord(v) ? v : {}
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

const RAW_KEYS = new Set(["reading.sections"])
const LINE_RE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/

function quote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
}

function renderValue(dotted: string, value: string): string {
  if (RAW_KEYS.has(dotted)) {
    const items = value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
    return `[${items.map(quote).join(", ")}]`
  }
  return quote(value)
}

function unquote(raw: string): string {
  const text = raw.trim().startsWith('"') ? raw.trim() : raw.split("#")[0].trim()
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\")
  }
  return text
}

/** 把 channels.*、reading.* 写回 config.local.toml：逐行替换保留注释，缺失键追到对应段落，写前备份 5 份。 */
export function saveLocal(updates: Record<string, string>): { changed: string[]; appended: string[] } {
  if (!Object.keys(updates).length) return { changed: [], appended: [] }

  const file = localPath()
  const dir = configDir()
  const text = existsSync(file) ? readFileSync(file, "utf8") : "# 本机私有配置，不入库\n"
  const lines = text.split(/\r?\n/)
  const changed: string[] = []
  const appended: string[] = []
  const missing = new Map<string, string[]>()

  for (const [dotted, value] of Object.entries(updates)) {
    const [sec, key] = dotted.split(".")
    let inSection = false
    let replaced = false
    for (let i = 0; i < lines.length; i += 1) {
      const stripped = lines[i].trim()
      if (stripped.startsWith("[") && stripped.endsWith("]")) {
        inSection = stripped.slice(1, -1).trim() === sec
        continue
      }
      const m = LINE_RE.exec(lines[i])
      if (inSection && m && m[1] === key) {
        if (unquote(m[2]) !== value) {
          lines[i] = `${key} = ${renderValue(dotted, value)}`
          changed.push(dotted)
        }
        replaced = true
        break
      }
    }
    if (!replaced) {
      const list = missing.get(sec) ?? []
      list.push(`${key} = ${renderValue(dotted, value)}`)
      missing.set(sec, list)
      appended.push(dotted)
    }
  }

  for (const [sec, kv] of missing) {
    const header = `[${sec}]`
    const idx = lines.findIndex((l) => l.trim() === header)
    if (idx >= 0) lines.splice(idx + 1, 0, ...kv)
    else lines.push("", header, ...kv)
  }

  if (existsSync(file)) {
    const backupDir = path.join(dir, "backup")
    mkdirSync(backupDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)
    copyFileSync(file, path.join(backupDir, `config.local.toml.${stamp}`))
    const olds = readdirSync(backupDir).filter((n) => n.startsWith("config.local.toml.")).sort()
    for (const old of olds.slice(0, Math.max(0, olds.length - 5))) {
      unlinkSync(path.join(backupDir, old))
    }
  }

  mkdirSync(dir, { recursive: true })
  writeFileSync(file, `${lines.join("\n")}\n`, "utf8")
  try {
    chmodSync(file, 0o600)
  } catch {
    // Windows 上无意义
  }

  cached = null
  effectiveConfig()
  return { changed, appended }
}

/** 敏感值：优先环境变量，其次 config.local.toml 的 [secrets]。 */
export function secret(key: string, fallback = ""): string {
  return process.env[key] || String(section("secrets")[key] ?? fallback)
}
