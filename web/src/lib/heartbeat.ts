/** 心跳判活：一个组件的判定阈值只有一个来源，页面与探活不再各写一份。
 *
 * expected_interval_sec 由 heartbeats 表给出（组件自己申报的周期）。
 * 采集端是长连接，阈值按连接状态判；其余是定时任务，留两轮余量。
 */

import { secondsSince } from "./format"

export type Beat = {
  id: number
  source: string | null
  last_seen_at: Date | null
  disconnected_since: Date | null
  connected: boolean
  expected_interval_sec?: number | null
}

export type BeatState = { ok: boolean; state: string; detail: string }

const DAEMON_FALLBACK_SEC = 600
const SCHEDULED_FALLBACK_SEC = 720

export function beatState(beat: Beat): BeatState {
  const age = secondsSince(beat.last_seen_at)
  const deadline = beat.expected_interval_sec ?? (beat.id === 1 ? DAEMON_FALLBACK_SEC : SCHEDULED_FALLBACK_SEC)

  if (age === null) return { ok: false, state: "无心跳", detail: "还没有上报过" }

  // 采集端：能连上 QQ 才算正常，进程活着但断线同样要报
  if (beat.id === 1) {
    if (age > deadline) return { ok: false, state: "心跳停止", detail: `最近心跳距今 ${Math.floor(age / 60)} 分钟` }
    if (beat.disconnected_since) {
      const down = Math.floor((secondsSince(beat.disconnected_since) ?? 0) / 60)
      return { ok: false, state: "QQ 未连接", detail: `已断开 ${down} 分钟，期间群消息不会采集` }
    }
    return { ok: true, state: "正常", detail: "已连上 QQ" }
  }

  const ok = age <= deadline
  return {
    ok,
    state: ok ? "正常" : "停滞",
    detail: `距今 ${Math.floor(age / 60)} 分钟`,
  }
}
