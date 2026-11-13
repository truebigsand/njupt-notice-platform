"use client"

import { useState, useTransition } from "react"

import { previewReading } from "@/app/console/reading/actions"
import { Button } from "@/components/ui/button"

type SummaryPart = { intro?: string; detail?: string; comment?: string }
type Summary = { en?: SummaryPart; zh?: SummaryPart } | null

type PreviewResult = {
  ok: boolean
  note?: string
  title?: string
  section?: string
  words?: number
  url?: string
  subject?: string
  published?: string
  body?: string
  summary?: Summary
}

type JobResult = {
  ok?: boolean
  note?: string
  article?: Record<string, unknown> | null
  body?: string
  summary?: Summary
}

function toPreview(raw: JobResult, state: string): PreviewResult {
  const article = raw?.article ?? null
  if (state !== "done" || !article) {
    return { ok: false, note: raw?.note || "没有可用候选，可能都推过了，或抓取失败" }
  }
  return {
    ok: true,
    title: String(article.title ?? ""),
    section: String(article.section ?? ""),
    words: Number(article.words ?? 0),
    url: String(article.url ?? ""),
    subject: String(article.subject ?? ""),
    published: String(article.published_at ?? ""),
    body: String(raw.body ?? ""),
    summary: raw.summary ?? null,
  }
}

export function ReadingPreview() {
  const [result, setResult] = useState<PreviewResult | null>(null)
  const [pending, startTransition] = useTransition()

  const run = () => {
    startTransition(async () => {
      try {
        const { jid } = await previewReading()
        const deadline = Date.now() + 600_000
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, document.hidden ? 5000 : 1500))
          const res = await fetch(`/job/${jid}`, { cache: "no-store" })
          if (res.status === 401) {
            setResult({ ok: false, note: "登录已失效，刷新页面后重新登录" })
            return
          }
          if (!res.ok) continue
          const data = (await res.json()) as { state: string; result: string }
          if (data.state === "queued" || data.state === "running") continue
          let parsed: JobResult = {}
          try {
            parsed = JSON.parse(data.result || "{}") as JobResult
          } catch {
            setResult({ ok: false, note: "任务结果格式异常" })
            return
          }
          setResult(toPreview(parsed, data.state))
          return
        }
        setResult({ ok: false, note: "超过 10 分钟仍未结束，按失败处理" })
      } catch {
        setResult({ ok: false, note: "预览任务提交失败" })
      }
    })
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" onClick={run} disabled={pending}>
          {pending ? "抓取中…" : "预览候选"}
        </Button>
        <span className="text-xs text-muted-foreground">只挑不写：不发送、不落库；摘要是现算的，不入库</span>
      </div>

      {result && !result.ok ? <p className="text-sm text-destructive">{result.note}</p> : null}

      {result?.ok ? (
        <div className="space-y-2 rounded-lg border bg-muted/30 p-4">
          <div className="space-y-1">
            <a className="font-medium text-primary hover:underline" href={result.url} target="_blank" rel="noreferrer">
              {result.title}
            </a>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>{result.section}</span>
              <span className="tabular-nums">{result.words} 词</span>
              {result.published ? <span>发布于 {result.published}</span> : null}
              <span>邮件主题：{result.subject}</span>
            </div>
          </div>
          {result.summary ? (
            <div className="space-y-3 rounded-md border bg-background p-3 text-sm leading-relaxed">
              {[
                { key: "en", head: "English summary" },
                { key: "zh", head: "中文摘要" },
              ].map(({ key, head }) => {
                const part = result.summary?.[key as "en" | "zh"]
                if (!part) return null
                return (
                  <div key={key} className="space-y-1">
                    <div className="text-xs font-medium text-muted-foreground">{head}</div>
                    {[part.intro, part.detail, part.comment].filter(Boolean).map((line, index) => (
                      <p key={index}>{line}</p>
                    ))}
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">这次没有生成摘要（模型调用失败时照常发正文）。</p>
          )}
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background p-3 font-sans text-sm leading-relaxed">
            {result.body || "（这篇没有取到正文）"}
          </pre>
          <p className="text-xs text-muted-foreground">正文为抓取结果的前 2400 字，邮件里是全文。</p>
        </div>
      ) : null}
    </div>
  )
}
