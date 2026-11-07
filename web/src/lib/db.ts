import type { PrismaClient } from "@/generated/prisma"

import { buildDb } from "./db-failover"

const globalForDb = globalThis as unknown as { db?: PrismaClient }

export const db = globalForDb.db ?? buildDb()

if (process.env.NODE_ENV !== "production") {
  globalForDb.db = db
}
