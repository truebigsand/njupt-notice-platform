"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

import { cn } from "@/lib/utils"

export type NavItem = { href: string; label: string }

/** 命中最长的那条才算当前页；href 为 "/" 的项兜底，供详情页这类没有独立入口的路径使用。 */
function activeHref(pathname: string, items: NavItem[]): string | null {
  let best: string | null = null
  for (const item of items) {
    const hit =
      item.href === "/"
        ? true
        : pathname === item.href || pathname.startsWith(`${item.href}/`)
    if (hit && (!best || item.href.length > best.length)) best = item.href
  }
  return best
}

export function SiteNav({ items, right }: { items: NavItem[]; right?: React.ReactNode }) {
  const pathname = usePathname()
  const current = activeHref(pathname, items)

  return (
    <nav className="sticky top-0 z-10 flex min-h-13 items-center gap-3 overflow-x-auto border-b bg-background px-3 sm:gap-5 sm:px-5">
      <Link href="/" className="shrink-0 font-semibold tracking-tight">
        NJUPT
      </Link>
      <div className="flex shrink-0 items-center gap-1">
        {items.map((item) => {
          const active = item.href === current
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "shrink-0 rounded-md px-2.5 py-1.5 text-sm whitespace-nowrap transition-colors",
                active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
            >
              {item.label}
            </Link>
          )
        })}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-3 text-sm whitespace-nowrap">{right}</div>
    </nav>
  )
}
