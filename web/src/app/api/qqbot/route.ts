/** QQ 官方机器人回调：校对地址（op=13）、事件验签、绑定 openid、记录主动消息开关。 */

import { NextResponse } from "next/server"

import { reply } from "@/lib/channels/qqbot"
import { loadItems, patchItem, type Item } from "@/lib/channels/store"
import { db } from "@/lib/db"
import { signSecret, verifySecret } from "@/lib/qqsign"

type Payload = { op?: number; t?: string; d?: Record<string, unknown> }

/** 按 X-Bot-Appid 找对应的机器人通道；没匹配就取列表里第一条。 */
async function botItem(appid: string): Promise<Item | undefined> {
  const items = (await loadItems()).filter((item) => item.type === "qqbot")
  return (appid && items.find((item) => item.config.appid === appid)) || items[0]
}

export async function POST(request: Request) {
  const raw = await request.text()
  let payload: Payload
  try {
    payload = JSON.parse(raw) as Payload
  } catch {
    return NextResponse.json({ message: "请求体不是 JSON" }, { status: 400 })
  }

  const got = request.headers.get("x-bot-appid") ?? ""
  const item = await botItem(got)
  if (!item || !item.config.app_secret) {
    console.warn(`[qqbot] 收到 op=${payload.op ?? "?"} 回调，但没有配好的机器人通道`)
    return NextResponse.json({ message: "没有可用的机器人通道" }, { status: 503 })
  }
  const secret = item.config.app_secret

  // 开放平台校验回调地址：按 event_ts + plain_token 回签名，这一条不带验签头
  if (payload.op === 13) {
    const d = (payload.d ?? {}) as { plain_token?: string; event_ts?: string }
    const token = String(d.plain_token ?? "")
    return NextResponse.json({ plain_token: token, signature: signSecret(secret, String(d.event_ts ?? "") + token) })
  }

  const sig = request.headers.get("x-signature-ed25519") ?? ""
  const ts = request.headers.get("x-signature-timestamp") ?? ""
  if (!sig || !ts || (item.config.appid && got && got !== item.config.appid) || !verifySecret(secret, ts + raw, sig)) {
    console.warn(`[qqbot] 回调验签未通过 t=${payload.t ?? "?"} 有签名=${Boolean(sig)} 有时戳=${Boolean(ts)} appid=${got || "-"}`)
    return NextResponse.json({ message: "签名校验失败" }, { status: 401 })
  }

  if (payload.t === "C2C_MESSAGE_CREATE") {
    const d = (payload.d ?? {}) as { author?: { user_openid?: string }; id?: string }
    const openid = String(d.author?.user_openid ?? "")
    if (openid) {
      if (openid !== item.config.openid) await patchItem(item.id, { openid })
      if (d.id) await reply({ ...item, config: { ...item.config, openid } }, String(d.id), "已绑定提醒接收，之后的事项提醒会发到这里。")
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
