import { signIn } from "@/auth"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

export default function LoginPage() {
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
              await signIn("authentik", { redirectTo: "/console" })
            }}
          >
            <Button type="submit" className="w-full">用 Authentik 登录</Button>
          </form>
        </CardContent>
      </Card>
    </main>
  )
}
