import Link from "next/link"

import { Button } from "@/components/ui/button"

export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-col items-center gap-3 py-24 text-center">
      <p className="text-sm text-muted-foreground">404</p>
      <h1 className="text-lg font-semibold">这一页不存在</h1>
      <p className="text-sm text-muted-foreground">
        链接可能过期了，或者对应的内容已经删除。
      </p>
      <div className="flex justify-center gap-2">
        <Button render={<Link href="/" />} variant="default" size="sm">
          回到事项
        </Button>
        <Button render={<Link href="/console" />} variant="outline" size="sm">
          控制台
        </Button>
      </div>
    </main>
  )
}
