import { signIn } from "@/auth"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

export const instant = false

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
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 p-6">
      <Card>
        <CardHeader>
          <CardTitle>NJUPT 控制台</CardTitle>
          <CardDescription>登录由 Authentik 统一认证，账号需在 njupt-users 组内。</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            action={async () => {
              "use server"
              await signIn("authentik", { redirectTo: safeNext(callbackUrl) })
            }}
          >
            <Button type="submit" className="w-full">用 Authentik 登录</Button>
          </form>
          {next !== "/console" ? (
            <p className="mt-3 text-xs text-muted-foreground">登录后回到 {next}</p>
          ) : null}
        </CardContent>
      </Card>
    </main>
  )
}
