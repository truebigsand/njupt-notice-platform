import { NextResponse } from "next/server"

import { auth } from "@/auth"
import { db } from "@/lib/db"

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  // 附件是群里的原始文件（名单、成绩单之类），不给匿名访客
  const session = await auth()
  if (!session?.user) return new NextResponse("需要登录", { status: 401 })

  const { id } = await ctx.params
  if (!/^\d+$/.test(id)) return new NextResponse("not found", { status: 404 })
  const fileId = BigInt(id)

  const row = await db.item_files.findUnique({
    where: { id: fileId },
    select: { name: true, content: true },
  })
  if (!row || !row.content) return new NextResponse("附件不存在或未留存文件", { status: 404 })

  const bytes = Buffer.from(row.content)
  return new NextResponse(bytes, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      "Content-Length": String(bytes.length),
      "Cache-Control": "private, no-store",
    },
  })
}
