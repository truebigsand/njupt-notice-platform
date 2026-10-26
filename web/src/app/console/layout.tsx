import { signOut } from "@/auth"
import { SiteNav } from "@/components/site-nav"
import { Button } from "@/components/ui/button"
import { requireUser, userName } from "@/lib/guard"

const ITEMS = [
  { href: "/console", label: "概览" },
  { href: "/console/notice", label: "通知看板" },
  { href: "/console/channels", label: "通知通道" },
  { href: "/console/reading", label: "读报" },
  { href: "/console/monitor", label: "监测" },
]

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser()
  return (
    <>
      <SiteNav
        items={ITEMS}
        right={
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
        }
      />
      <main className="mx-auto w-full max-w-5xl space-y-5 p-5">{children}</main>
    </>
  )
}
