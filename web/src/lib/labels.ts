/** 后台枚举与界面文案的对照表。枚举取值只在后台流转，界面一律显示中文。 */

export const STATUSES = [
  { key: "new", label: "待办" },
  { key: "done", label: "已完成" },
  { key: "ignored", label: "已忽略" },
  { key: "expired", label: "已过期" },
] as const

export type StatusKey = (typeof STATUSES)[number]["key"]

const JOB_KINDS: Record<string, string> = {
  flush: "整理消息",
  history: "回溯历史",
  group: "刷新群列表",
  item: "重新分析",
  whitelist: "刷新白名单",
  "reading.preview": "预览读报",
  "reading.send": "发送读报",
  "reading.url": "按链接发送",
}

const CHANNELS: Record<string, string> = { qq: "QQ", mail: "邮件" }

const PUSH_KINDS: Record<string, string> = {
  new: "新事项",
  digest: "每日摘要",
  hourly: "小时合并",
  console: "控制台测试",
  item: "事项通知",
  reading: "读报推送",
  // 读报的 sends.kind 与上面的投递类型共用这一个映射
  daily: "每日推送",
  manual: "手动发送",
  alert: "未发出告警",
}

const kindLabel = (table: Record<string, string>, value: string) => table[value] ?? "其他"

export const jobLabel = (kind: string) => kindLabel(JOB_KINDS, kind)
export const channelLabel = (channel: string) => kindLabel(CHANNELS, channel)
export const pushKindLabel = (kind: string) => {
  if (kind.startsWith("due")) return "到期提醒"
  return kindLabel(PUSH_KINDS, kind)
}
