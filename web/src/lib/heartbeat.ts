/** 心跳判活：阈值只有一个来源，页面与探活不再各写一份。
 *
 * stale_after_sec 由 heartbeats 表给出（每行自己申报多久没心跳算失效）。
 * 采集端是长连接，除了心跳还要看 QQ 连接状态。
 */

import { secondsSince } from "./format"

export type Beat = {
  id: number
  component: string
  source: string | null
  last_seen_at: Date | null
  disconnected_since: Date | null
  connected: boolean
  /** 超过这么多秒没有心跳即判失效，来自表而不是代码里的常数 */
  stale_after_sec: number
}

export type BeatState = { ok: boolean; state: string; detail: string }

export function beatState(beat: Beat): BeatState {
  const age = secondsSince(beat.last_seen_at)
  if (age === null) return { ok: false, state: "无心跳", detail: "还没有上报过" }

  const deadline = beat.stale_after_sec
  const late = age > deadline
  const minutes = Math.floor(age / 60)

  if (beat.component === "collector") {
    if (late) return { ok: false, state: "心跳停止", detail: `最近心跳距今 ${minutes} 分钟` }
    if (beat.disconnected_since) {
      const down = Math.floor((secondsSince(beat.disconnected_since) ?? 0) / 60)
      return { ok: false, state: "QQ 未连接", detail: `已断开 ${down} 分钟，期间群消息不会采集` }
    }
    return { ok: true, state: "正常", detail: "已连上 QQ" }
  }

  return { ok: !late, state: late ? "停滞" : "正常", detail: `距今 ${minutes} 分钟` }
}
