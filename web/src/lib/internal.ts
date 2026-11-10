import { timingSafeEqual } from "node:crypto"

/** 内部接口的令牌比较：定长比较，顺带挡住空令牌。 */
export function internalAuthorized(request: Request): boolean {
  const token = process.env.INTERNAL_TOKEN ?? ""
  const given = request.headers.get("x-internal-token") ?? ""
  if (!token || !given) return false
  const a = Buffer.from(token)
  const b = Buffer.from(given)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
