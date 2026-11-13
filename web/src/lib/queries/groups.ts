/** 群白名单的读模型。 */

import { db } from "@/lib/db"

export async function list() {
  return db.groups.findMany({ orderBy: [{ enabled: "desc" }, { id: "asc" }] })
}

/** 每个群名下有事项的条数（含停用群：白名单页要看到停用群还剩多少）。 */
export async function itemCounts(): Promise<Map<string, number>> {
  const rows = await db.$queryRaw<Array<{ group_id: bigint; n: bigint }>>`
    SELECT group_id, count(*) AS n FROM items GROUP BY group_id`
  return new Map(rows.map((row) => [String(row.group_id), Number(row.n)]))
}
