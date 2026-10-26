import { redirect } from "next/navigation"

import { auth } from "@/auth"

/** 服务端动作里用：没登录就回登录页。 */
export async function requireUser() {
  const session = await auth()
  if (!session?.user) redirect("/login")
  return session.user
}

export function userName(user: { name?: string | null; email?: string | null } | undefined): string {
  return user?.name ?? user?.email ?? "未知用户"
}
