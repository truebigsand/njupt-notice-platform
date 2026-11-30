/** QQ 官方机器人回调：校对地址（op=13）、事件验签、绑定 openid、消息按钮互动、记录主动消息开关。 */

import { NextResponse } from "next/server"

import { interactionAck, itemKeyboard, reply, replyPassive, replyPassiveText, sendMarkdown } from "@/lib/channels/qqbot"
import { loadItems, patchItem, type Item } from "@/lib/channels/store"
import { section } from "@/lib/config"
import { db } from "@/lib/db"
import { STATUSES } from "@/lib/labels"
import { signSecret, verifySecret } from "@/lib/qqsign"

type Payload = { id?: string; op?: number; t?: string; d?: Record<string, unknown> }

type Resolved = { button_data?: string }

/** 回应互动事件；失败要留痕，否则只能从用户侧「一直转圈」发现问题。 */
async function ack(item: Item, interactionId: string, code = 0): Promise<boolean> {
  const ok = await interactionAck(item, interactionId, code)
  if (!ok) console.error(`[qqbot] 回应互动失败 id=${interactionId} code=${code}`)
  return ok
}

/** 按 X-Bot-Appid 找对应的机器人通道；没配就取列表里第一条，配了但对不上就不认。 */
async function botItem(appid: string): Promise<Item | undefined> {
  let items: Item[]
  try {
    items = (await loadItems()).filter((item) => item.type === "qqbot")
  } catch (err) {
    // 读配置失败时不硬撑，按「没有可用通道」处理，平台会重投
    console.error("[qqbot] 读取通道配置失败", err)
    return undefined
  }
  if (!appid) return items[0]
  return items.find((item) => item.config.appid === appid)
}

/** 按钮 data 形如 st:<itemId>:<status>；已过期由系统判定，不接受手动设置。 */
function parseButton(data: string): { itemId: number; status: string } | null {
  const [prefix, rawId, status] = data.split(":")
  if (prefix !== "st" || !rawId || !status) return null
  const itemId = Number(rawId)
  if (!Number.isSafeInteger(itemId) || itemId <= 0) return null
  if (status === "expired") return null
  if (!STATUSES.some((entry) => entry.key === status)) return null
  return { itemId, status }
}

const labelOf = (key: string) => STATUSES.find((entry) => entry.key === key)?.label ?? key

/** 先被动回复（event_id 用互动事件 id），平台拒绝时用主动消息兜底。 */
async function answer(item: Item, eventId: string, markdown: string, kb?: unknown): Promise<void> {
  const [ok, note] = await replyPassive(item, eventId, markdown, kb)
  if (ok) {
    console.info(`[qqbot] 被动回复成功 event_id=${eventId} ${note}`)
    return
  }
  console.error(`[qqbot] 被动回复失败 event_id=${eventId} ${note}`)
  const [ok2, note2] = await replyPassiveText(item, eventId, markdown.replace(/\*\*/g, ""))
  if (ok2) {
    console.info(`[qqbot] 被动文本回复成功 event_id=${eventId} ${note2}`)
    return
  }
  console.error(`[qqbot] 被动文本回复失败 event_id=${eventId} ${note2}`)
  const [ok3, note3] = await sendMarkdown(item, markdown, kb)
  if (ok3) {
    console.warn(`[qqbot] 改用主动消息 ${note3}`)
    return
  }
  console.error(`[qqbot] 主动消息兜底也失败 ${note3}`)
}

/** 消息按钮互动：改事项状态，改了才回一条新消息，没改只回应。
 *
 * 两个 id 不能混用：报文外层 id 形如 INTERACTION_CREATE:<uuid>，带前缀，是被动回复的 event_id；
 * d.id 不带前缀，只能用于 PUT /interactions/{id} 回应。
 */
async function onInteraction(item: Item, d: Record<string, unknown>, eventId: string): Promise<void> {
  const id = String(d.id ?? "")
  if (!id) return
  // 只处理消息按钮（11）；其它互动类型没有可做的动作，回一声让客户端停下即可
  if (Number(d.type ?? 0) !== 11) {
    await ack(item, id, 0)
    return
  }
  if (String(d.scene ?? "c2c") !== "c2c") {
    await ack(item, id, 0)
    return
  }
  const openid = String(d.user_openid ?? "")
  if (!openid || openid !== item.config.openid) {
    await ack(item, id, 4)
    return
  }

  const resolved = (((d.data ?? {}) as { resolved?: Resolved }).resolved ?? {}) as Resolved
  const buttonData = String(resolved.button_data ?? "")
  const parsed = parseButton(buttonData)
  console.info(`[qqbot] 互动 id=${id} event_id=${eventId || "-"} data=${buttonData} 解析=${parsed ? `${parsed.itemId}/${parsed.status}` : "失败"}`)
  if (!parsed) {
    await ack(item, id, 0)
    // 旧消息里残留的「已过期」按钮，明确告诉它为什么不行
    const reason = buttonData.endsWith(":expired") ? "「已过期」由系统自动判定，不能手动设置。" : "无法识别的操作。"
    await answer(item, eventId, reason)
    return
  }

  let row: { id: bigint; title: string; status: string } | null = null
  try {
    row = await db.items.findUnique({
      where: { id: BigInt(parsed.itemId) },
      select: { id: true, title: true, status: true },
    })
  } catch (err) {
    console.error("[qqbot] 查事项失败", err)
  }
  if (!row) {
    await ack(item, id, 0)
    await answer(item, eventId, "事项已不存在。")
    return
  }
  if (row.status === parsed.status) {
    // 状态没变：只回应，不发消息（旧消息反复点同一状态属于这种情况）
    await ack(item, id, 0)
    return
  }

  try {
    await db.items.update({
      where: { id: row.id },
      data: { status: parsed.status, updated_at: new Date() },
    })
  } catch (err) {
    console.error("[qqbot] 改事项状态失败", err)
    await ack(item, id, 1)
    await answer(item, eventId, "改动没有生效，稍后再试。")
    return
  }
  // 记账失败不影响已经改好的状态，单独兜住
  try {
    await db.events.create({
      data: { level: "info", source: "qqbot", message: `事项 #${parsed.itemId} 标记为${labelOf(parsed.status)}` },
    })
  } catch (err) {
    console.error("[qqbot] 记事件失败（状态已改）", err)
  }

  await ack(item, id, 0)
  const board = String(section("notify").board_url ?? "").trim()
  const kb = itemKeyboard(parsed.itemId, parsed.status, board ? { label: "打开看板", url: board } : undefined)
  const title = row.title.slice(0, 60)
  await answer(item, eventId, `已标记为「${labelOf(parsed.status)}」：**${title}**`, kb)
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
    console.warn(`[qqbot] 收到 op=${payload.op ?? "?"} 回调，但没有匹配的机器人通道（appid=${got || "-"}）`)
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

  try {
    if (payload.t === "INTERACTION_CREATE") {
      await onInteraction(item, payload.d ?? {}, String(payload.id ?? ""))
    } else if (payload.t === "C2C_MESSAGE_CREATE") {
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
  } catch (err) {
    // 任何异常都不能把平台的回调打成 500，否则事件会重投
    console.error(`[qqbot] 处理 ${payload.t ?? "?"} 失败`, err)
  }

  return NextResponse.json({ op: 12 })
}
