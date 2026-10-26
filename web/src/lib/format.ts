const TZ = "Asia/Shanghai"

const dateTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
})

const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: TZ,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
})

const monthDay = new Intl.DateTimeFormat("zh-CN", {
  timeZone: TZ,
  month: "2-digit",
  day: "2-digit",
})

export function fmt(value: Date | null | undefined): string {
  if (!value) return "—"
  return dateTime.format(value).replace(/\//g, "-")
}

export function fmtClock(value: Date | null | undefined): string {
  if (!value) return "—"
  return clock.format(value)
}

export function fmtMonthDay(value: Date | null | undefined): string {
  if (!value) return "—"
  return monthDay.format(value).replace(/\//g, "-")
}

export function ago(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—"
  const units: Array<[number, string]> = [
    [86400, "天"],
    [3600, "小时"],
    [60, "分钟"],
  ]
  for (const [unit, label] of units) {
    if (seconds >= unit) return `${Math.floor(seconds / unit)} ${label}前`
  }
  return `${seconds} 秒前`
}

export function secondsSince(value: Date | null | undefined): number | null {
  if (!value) return null
  return Math.max(0, Math.floor((Date.now() - value.getTime()) / 1000))
}

export function snippet(text: string, n = 90): string {
  return text.length > n ? `${text.slice(0, n)}…` : text
}
