import { auth } from "@/auth"

// Next 16 起 middleware 改名为 proxy；Auth.js 导出的 auth 本身就是请求处理函数。
// 控制台整站、看板的维护页需要登录；看板读页面公开，写操作由各自的 server action 再校验一次。
export const proxy = auth

export const config = {
  matcher: ["/console/:path*", "/maintain"],
}
