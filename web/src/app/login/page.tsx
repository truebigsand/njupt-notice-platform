import Link from "next/link"

import { signIn } from "@/auth"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

export const instant = false

export const metadata = { title: "登录" }

/** 只取站内路径：既能吃相对路径，也能吃鉴权中间件写进来的绝对地址，避免开放重定向。 */
function safeNext(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (!value) return "/console"
  let path = value
  try {
    const url = new URL(value)
    path = `${url.pathname}${url.search}`
  } catch {
    // 已经是相对路径
  }
  if (!path.startsWith("/") || path.startsWith("//")) return "/console"
  return path
}

export default async function LoginPage(props: { searchParams: Promise<{ callbackUrl?: string | string[] }> }) {
  const { callbackUrl } = await props.searchParams
  const next = safeNext(callbackUrl)

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-4 p-6">
      <Link href="/" className="text-center text-lg font-semibold tracking-tight">
        NJUPT
      </Link>
      <Card>
        <CardHeader>
          <CardTitle>登录</CardTitle>
          <CardDescription>看板可以匿名看；控制台与看板的写操作需要登录。账号须在 njupt-users 组内。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <form
            action={async () => {
              "use server"
              await signIn("authentik", { redirectTo: safeNext(callbackUrl) })
            }}
          >
            <Button type="submit" className="w-full">
              用 Authentik 登录
            </Button>
          </form>
          <p className="text-center text-xs text-muted-foreground">登录后回到 {next}</p>
        </CardContent>
      </Card>
      <p className="text-center text-xs text-muted-foreground">
        <Link className="underline-offset-4 hover:underline" href="/">
          先随便看看看板
        </Link>
      </p>
    </main>
  )
}
