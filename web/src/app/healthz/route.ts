import { db } from "@/lib/db"

export async function GET(request: Request) {
  const deep = new URL(request.url).searchParams.get("deep")
  const headers = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }

  // 就绪探针只问进程活没活：主库故障时看板仍要能读，不能因为查库失败把 Pod 全部摘掉。
  if (!deep) return new Response("ok", { status: 200, headers })

  try {
    await db.$queryRaw`SELECT 1`
    return new Response("ok db", { status: 200, headers })
  } catch (err) {
    return new Response(`db down: ${(err as Error).message}`, { status: 503, headers })
  }
}
