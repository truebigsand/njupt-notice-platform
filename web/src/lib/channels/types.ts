/** 通道类型定义：页面按这里的字段渲染，分发按 family 归组。 */

export type Family = "mail" | "qq"
export type ChannelType = "smtp" | "qqbot" | "onebot"
export type Mode = "always" | "fallback"

export type Field = {
  key: string
  label: string
  secret?: boolean
  hint?: string
  options?: Array<{ value: string; label: string }>
}

export type Def = {
  label: string
  family: Family
  /** 必填项，缺一项就判为「未配置」，不会发出半成品请求 */
  required: string[]
  fields: Field[]
}

export const DEFS: Record<ChannelType, Def> = {
  smtp: {
    label: "邮件（SMTP）",
    family: "mail",
    required: ["host", "user", "password"],
    fields: [
      { key: "host", label: "SMTP 主机" },
      { key: "port", label: "端口", hint: "587 走 STARTTLS，465 走 SSL" },
      {
        key: "ssl",
        label: "安全方式",
        options: [
          { value: "false", label: "STARTTLS（587）" },
          { value: "true", label: "SSL（465）" },
        ],
      },
      { key: "user", label: "发件账号" },
      { key: "password", label: "发件口令", secret: true, hint: "留空＝不改" },
      { key: "to", label: "收件人", hint: "多个用英文逗号分隔" },
      { key: "from_name", label: "显示名 · 默认" },
      { key: "from_name_notice", label: "显示名 · 通知平台" },
      { key: "from_name_reading", label: "显示名 · 读报" },
    ],
  },
  qqbot: {
    label: "QQ 官方机器人",
    family: "qq",
    required: ["appid", "app_secret", "openid"],
    fields: [
      { key: "appid", label: "AppID", hint: "QQ 开放平台 → 开发设置" },
      { key: "app_secret", label: "AppSecret", secret: true, hint: "留空＝不改" },
      { key: "openid", label: "收件 openid", hint: "在 QQ 里给机器人发一句话后自动写入" },
      {
        key: "format",
        label: "格式",
        hint: "平台拒收富文本时会自动退回纯文本",
        options: [
          { value: "markdown", label: "富文本（Markdown）" },
          { value: "text", label: "纯文本" },
        ],
      },
    ],
  },
  onebot: {
    label: "QQ OneBot",
    family: "qq",
    required: ["url", "default_uin"],
    fields: [
      { key: "url", label: "OneBot 地址", hint: "ws://主机:端口" },
      { key: "token", label: "OneBot token", secret: true, hint: "留空＝不改" },
      { key: "default_uin", label: "收件 QQ" },
    ],
  },
}

export const TYPES = Object.keys(DEFS) as ChannelType[]

export function defOf(type: string): Def | undefined {
  return DEFS[type as ChannelType]
}

export function ready(type: string, config: Record<string, string>): boolean {
  const def = defOf(type)
  if (!def) return false
  return def.required.every((key) => (config[key] ?? "").trim() !== "")
}
