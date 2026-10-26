import { NextResponse } from "next/server"

import { noticeDb } from "@/lib/db"

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const fileId = Number(id)
  if (!Number.isFinite(fileId)) return new NextResponse("not found", { status: 404 })

  const row = await noticeDb.item_files.findUnique({ where: { id: BigInt(fileId) } })
  if (!row || !row.content) return new NextResponse("附件不存在或未留存文件", { status: 404 })

  const bytes = Buffer.from(row.content)
  return new NextResponse(bytes, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      "Content-Length": String(bytes.length),
    },
  })
}
