import { PrismaClient as ConsoleClient } from "@/generated/console"
import { PrismaClient as NoticeClient } from "@/generated/notice"

const globalForDb = globalThis as unknown as {
  consoleDb?: ConsoleClient
  noticeDb?: NoticeClient
}

export const db = globalForDb.consoleDb ?? new ConsoleClient()
export const noticeDb = globalForDb.noticeDb ?? new NoticeClient()

if (process.env.NODE_ENV !== "production") {
  globalForDb.consoleDb = db
  globalForDb.noticeDb = noticeDb
}
