"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

import { cn } from "@/lib/utils"

export type NavItem = { href: string; label: string }

export function SiteNav({ items, right }: { items: NavItem[]; right?: React.ReactNode }) {
  const pathname = usePathname()
  return (
    <nav className="sticky top-0 z-10 flex h-13 items-center gap-4 border-b bg-background px-5">
      <Link href="/" className="font-semibold">
        NJUPT
      </Link>
      <div className="flex items-center gap-4 text-sm">
        {items.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`)
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn("text-muted-foreground hover:text-foreground", active && "text-foreground font-medium")}
            >
              {item.label}
            </Link>
          )
        })}
      </div>
      <div className="ml-auto flex items-center gap-3 text-sm">{right}</div>
    </nav>
  )
}
