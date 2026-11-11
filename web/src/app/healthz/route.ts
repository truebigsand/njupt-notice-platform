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
    // 这个路由对外可访问，只回状态，不回错误细节（里面的主机名与端口不该暴露）
    console.error("[healthz] 数据库探测失败", err)
    return new Response("db down", { status: 503, headers })
  }
}
