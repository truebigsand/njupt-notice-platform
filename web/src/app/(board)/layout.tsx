import Link from "next/link"
import { connection } from "next/server"

import { auth, signIn, signOut } from "@/auth"
import { SiteNav } from "@/components/site-nav"
import { Button } from "@/components/ui/button"
import { userName } from "@/lib/guard"

const ITEMS = [
  { href: "/", label: "事项" },
  { href: "/calendar", label: "日历" },
  { href: "/groups", label: "群" },
  { href: "/maintain", label: "维护" },
]

export default async function BoardLayout({ children }: { children: React.ReactNode }) {
  await connection()
  const session = await auth()
  const user = session?.user

  return (
    <>
      <SiteNav
        items={ITEMS}
        right={
          <>
            <Link className="text-muted-foreground hover:text-foreground" href="/console">
              控制台
            </Link>
            {user ? (
              <>
                <span className="text-muted-foreground">{userName(user)}</span>
                <form
                  action={async () => {
                    "use server"
                    await signOut({ redirectTo: "/" })
                  }}
                >
                  <Button variant="ghost" size="sm" type="submit">
                    退出
                  </Button>
                </form>
              </>
            ) : (
              <form
                action={async () => {
                  "use server"
                  await signIn("authentik", { redirectTo: "/maintain" })
                }}
              >
                <Button variant="ghost" size="sm" type="submit">
                  登录
                </Button>
              </form>
            )}
          </>
        }
      />
      <main className="mx-auto w-full max-w-5xl space-y-5 p-5">{children}</main>
    </>
  )
}
