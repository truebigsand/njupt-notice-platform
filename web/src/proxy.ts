import { auth } from "@/auth"

// Next 16 起 middleware 改名为 proxy；Auth.js 导出的 auth 本身就是请求处理函数
export const proxy = auth

export const config = {
  matcher: ["/console/:path*"],
}
