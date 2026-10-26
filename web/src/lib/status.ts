/** 事项状态的着色：徽标与切换按钮共用一套，避免同一个状态在不同页面两种颜色。 */
export const STATUS_TONE: Record<string, string> = {
  new: "border-sky-600/30 bg-sky-50 text-sky-700",
  done: "border-emerald-600/30 bg-emerald-50 text-emerald-700",
  ignored: "border-zinc-300 bg-zinc-50 text-zinc-600",
  expired: "border-rose-600/30 bg-rose-50 text-rose-700",
}

export const STATUS_BUTTON: Record<string, string> = {
  new: "border-sky-600/30 text-sky-700 hover:bg-sky-50 hover:text-sky-800",
  done: "border-emerald-600/30 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800",
  ignored: "border-zinc-300 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-700",
  expired: "border-rose-600/30 text-rose-700 hover:bg-rose-50 hover:text-rose-800",
}

export function statusTone(key: string): string {
  return STATUS_TONE[key] ?? STATUS_TONE.ignored
}

export function statusButtonTone(key: string): string {
  return STATUS_BUTTON[key] ?? STATUS_BUTTON.ignored
}
