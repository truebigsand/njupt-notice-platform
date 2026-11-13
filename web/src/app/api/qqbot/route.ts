/** QQ 官方机器人回调：校对地址（op=13）、事件验签、绑定 openid、记录主动消息开关。 */

import { NextResponse } from "next/server"

import { ready, saveLocal, section } from "@/lib/config"
import { db } from "@/lib/db"
import { replyBot } from "@/lib/qqbot"
import { signSecret, verifySecret } from "@/lib/qqsign"

type Payload = { op?: number; t?: string; d?: Record<string, unknown> }

function field(name: string): string {
  return String(section("channels")[name] ?? "").trim()
}

export async function POST(request: Request) {
  const raw = await request.text()
  let payload: Payload
  try {
    payload = JSON.parse(raw) as Payload
  } catch {
    return NextResponse.json({ message: "请求体不是 JSON" }, { status: 400 })
  }

  // 这个端点只在配置回调、收消息时被打到，直接读最新值，别用进程里那份可能还没刷新的缓存
  await ready(true)
  const secret = field("qqbot_app_secret")
  if (!secret) {
    console.warn(`[qqbot] 收到 op=${payload.op ?? "?"} 回调，但还没有 AppSecret`)
    return NextResponse.json({ message: "未配置机器人密钥" }, { status: 503 })
  }

  // 开放平台校验回调地址：按 event_ts + plain_token 回签名，这一条不带验签头
  if (payload.op === 13) {
    const d = (payload.d ?? {}) as { plain_token?: string; event_ts?: string }
    const token = String(d.plain_token ?? "")
    return NextResponse.json({ plain_token: token, signature: signSecret(secret, String(d.event_ts ?? "") + token) })
  }

  const sig = request.headers.get("x-signature-ed25519") ?? ""
  const ts = request.headers.get("x-signature-timestamp") ?? ""
  const appid = field("qqbot_appid")
  const got = request.headers.get("x-bot-appid") ?? ""
  if (!sig || !ts || (appid && got && got !== appid) || !verifySecret(secret, ts + raw, sig)) {
    console.warn(`[qqbot] 回调验签未通过 t=${payload.t ?? "?"} 有签名=${Boolean(sig)} 有时戳=${Boolean(ts)} appid=${got || "-"}`)
    return NextResponse.json({ message: "签名校验失败" }, { status: 401 })
  }

  if (payload.t === "C2C_MESSAGE_CREATE") {
    const d = (payload.d ?? {}) as { author?: { user_openid?: string }; id?: string }
    const openid = String(d.author?.user_openid ?? "")
    if (openid) {
      if (openid !== field("qqbot_openid")) await saveLocal({ "channels.qqbot_openid": openid })
      if (d.id) await replyBot(openid, String(d.id), "已绑定提醒接收，之后的事项提醒会发到这里。")
    }
  } else if (payload.t === "C2C_MSG_REJECT" || payload.t === "C2C_MSG_RECEIVE") {
    const off = payload.t === "C2C_MSG_REJECT"
    await db.events.create({
      data: {
        level: off ? "warn" : "info",
        source: "qqbot",
        message: off
          ? "用户在 QQ 里关闭了机器人的主动消息，提醒将发不出去"
          : "用户在 QQ 里重新打开了机器人的主动消息",
      },
    })
  }

  return NextResponse.json({ op: 12 })
}
