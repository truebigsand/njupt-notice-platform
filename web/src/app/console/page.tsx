import { signOut } from "@/auth"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

// 页面依赖登录态，不能预渲染
export const instant = false

export default async function ConsolePage() {
  const { auth } = await import("@/auth")
  const session = await auth()
  const user = session?.user?.name ?? session?.user?.email ?? "未知用户"

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">控制台</h1>
        <form
          action={async () => {
            "use server"
            await signOut({ redirectTo: "/" })
          }}
        >
          <Button variant="ghost" size="sm">{user} · 退出</Button>
        </form>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>这台控制台做什么</CardTitle>
          <CardDescription>
            只放“改一次就不动”的配置与基础测试：通知通道凭据、读报参数。
            业务数据（事项、群白名单、维护任务）在事项看板里改。
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          当前登录方式为 Authentik 单点登录，账号需在 njupt-users 组内。
        </CardContent>
      </Card>
    </main>
  )
}
