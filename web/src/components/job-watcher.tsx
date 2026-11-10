"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"

export function JobWatcher({ id }: { id: number }) {
  const router = useRouter()
  const [text, setText] = useState("已下发，正在执行…")

  useEffect(() => {
    let stop = false
    const started = Date.now()
    const tick = async () => {
      try {
        const res = await fetch(`/job/${id}`, { cache: "no-store" })
        if (!res.ok) {
          setText(res.status === 401 ? "登录已失效，刷新页面后重新登录" : "取不到任务状态，稍后重试")
          if (!stop) setTimeout(tick, 5000)
          return
        }
        const data = (await res.json()) as { state: string; result: string }
        if (stop) return
        if (data.state === "queued" || data.state === "running") {
          if (Date.now() - started < 600_000) {
            setText(data.state === "queued" ? "已下发，等待执行…" : "已下发，正在执行…")
            setTimeout(tick, document.hidden ? 5000 : 2000)
            return
          }
          setText("超过 10 分钟仍未结束，按失败处理")
        } else {
          setText(data.result || (data.state === "done" ? "已完成" : "执行失败"))
        }
        router.refresh()
      } catch {
        if (!stop) setTimeout(tick, 3000)
      }
    }
    tick()
    return () => {
      stop = true
    }
  }, [id, router])

  return <span>{text}</span>
}
