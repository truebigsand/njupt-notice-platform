import { redirect } from "next/navigation"

/** 旧地址：看板的维护页已并入控制台的「通知看板」。 */
export function GET() {
  redirect("/console/notice")
}
