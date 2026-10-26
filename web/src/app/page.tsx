import Link from "next/link"

import { Button } from "@/components/ui/button"

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold">NJUPT · 通知平台</h1>
      <p className="text-sm text-muted-foreground">
        事项看板正在迁移到新站点。控制台已经可用。
      </p>
      <div className="flex gap-3">
        <Button render={<Link href="/console" />}>打开控制台</Button>
      </div>
    </main>
  )
}
