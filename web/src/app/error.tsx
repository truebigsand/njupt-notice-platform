"use client"

import Link from "next/link"

import { Button } from "@/components/ui/button"

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-col items-center gap-3 py-24 text-center">
      <p className="text-sm text-muted-foreground">出错了</p>
      <h1 className="text-lg font-semibold">这一页没能打开</h1>
      <p className="text-sm text-muted-foreground">
        可能是数据库或后台服务暂时不可用。稍等几秒再试；反复出现就去看监测页。
      </p>
      <div className="flex justify-center gap-2">
        <Button type="button" size="sm" onClick={() => reset()}>
          再试一次
        </Button>
        <Button render={<Link href="/console/monitor" />} variant="outline" size="sm">
          监测页
        </Button>
      </div>
    </main>
  )
}
