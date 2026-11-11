import { Prisma, PrismaClient } from "@/generated/prisma"

type Target = "primary" | "standby"

const CONNECTION_CODES = new Set(["P1001", "P1002", "P1017", "P2024"])
const PROBE_INTERVAL_MS = 10_000

const urls: Partial<Record<Target, string>> = {
  primary: process.env.DATABASE_URL,
  standby: process.env.DATABASE_URL_STANDBY,
}

let active: Target = "primary"
let refreshing: Promise<void> | null = null
const clients: Partial<Record<Target, PrismaClient>> = {}
const extended: Partial<Record<Target, PrismaClient>> = {}

function clientOf(target: Target): PrismaClient {
  return (clients[target] ??= new PrismaClient({ datasourceUrl: urls[target] }))
}

/** 连接类错误：够不到、超时、连接被服务端关掉、连接池等待超时 */
export function isConnectionError(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientInitializationError) return true
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === "string" && CONNECTION_CODES.has(code)
}

/** 拦截每个操作：一旦是连接类错误就触发一轮探测；不做自动重试（避免事务外重放与重复写） */
export const failover = Prisma.defineExtension({
  name: "database-failover",
  query: {
    $allOperations: async ({ args, query }) => {
      try {
        return await query(args)
      } catch (err) {
        if (isConnectionError(err)) void refresh()
        throw err
      }
    },
  },
})

async function probe(target: Target): Promise<"writable" | "readonly" | "down"> {
  if (!urls[target]) return "down"
  try {
    const rows = await clientOf(target).$queryRaw<Array<{ in_recovery: boolean }>>`
      select pg_is_in_recovery() as in_recovery`
    return rows[0]?.in_recovery ? "readonly" : "writable"
  } catch {
    return "down"
  }
}

/** 可写优先；没有可写就退到可读（保证看板能渲染）；都不通就维持现状 */
async function pick(): Promise<Target> {
  const [primary, standby] = await Promise.all([probe("primary"), probe("standby")])
  // 两台同时可写说明已经分叉（主库重启后没停在恢复模式）：此时切过去可能读到落后的那份，
  // 宁可停在当前连接上告警，也不要在两份数据之间来回跳。
  if (primary === "writable" && standby === "writable") {
    console.error("[db] 两台库都可写，疑似分叉，保持当前连接不切换")
    return active
  }
  if (primary === "writable") return "primary"
  if (standby === "writable") return "standby"
  if (primary === "readonly") return "primary"
  if (standby === "readonly") return "standby"
  return active
}

export async function refresh(): Promise<void> {
  if (!urls.standby) return
  if (refreshing) return refreshing
  refreshing = (async () => {
    try {
      const next = await pick()
      if (next !== active) {
        active = next
        console.log(`[db] active=${next}`)
      }
    } catch (err) {
      console.error("[db] 探测失败", err)
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

function extendedOf(target: Target): PrismaClient {
  return (extended[target] ??= clientOf(target).$extends(failover) as unknown as PrismaClient)
}

const globalForDb = globalThis as unknown as {
  njuptDb?: PrismaClient
  njuptDbTimer?: ReturnType<typeof setInterval>
}

export function buildDb(): PrismaClient {
  if (globalForDb.njuptDb) return globalForDb.njuptDb

  if (!urls.standby) {
    globalForDb.njuptDb = new PrismaClient()
    return globalForDb.njuptDb
  }

  console.log(`[db] active=${active}`)
  void refresh()
  globalForDb.njuptDbTimer ??= setInterval(() => void refresh(), PROBE_INTERVAL_MS)
  globalForDb.njuptDbTimer.unref()

  globalForDb.njuptDb = new Proxy({} as PrismaClient, {
    get(_target, prop) {
      const client = extendedOf(active)
      const value = Reflect.get(client, prop, client)
      return typeof value === "function" ? value.bind(client) : value
    },
  })
  return globalForDb.njuptDb
}
