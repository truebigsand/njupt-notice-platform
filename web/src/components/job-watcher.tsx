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
        if (!res.ok) return
        const data = (await res.json()) as { state: string; result: string }
        if (stop) return
        const pending = data.state === "queued" || data.state === "running"
        if (pending && Date.now() - started < 600_000) {
          setText("已下发，正在执行…")
          setTimeout(tick, 1500)
          return
        }
        setText(pending ? "超过 10 分钟仍未结束，按失败处理" : data.result || "已完成")
        router.refresh()
      } catch {
        if (!stop) setTimeout(tick, 2500)
      }
    }
    tick()
    return () => {
      stop = true
    }
  }, [id, router])

  return <span>{text}</span>
}
