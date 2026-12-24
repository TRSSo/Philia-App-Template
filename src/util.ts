import type * as Philia from "philia/protocol/type"

type CrossLangGroupEvent = Partial<Philia.Event.GroupMessage> & {
  user?: Partial<Philia.Event.GroupMessage["user"]> | null
  member?: Partial<Philia.Contact.GroupMember> | null
}

function pickNonEmptyString(...candidates: unknown[]): string {
  for (const value of candidates) {
    if (typeof value === "string") {
      const trimmed = value.trim()
      if (trimmed) return trimmed
    }
  }
  return ""
}

/**
 * 提取消息事件中的纯文本内容：
 * - 当 `event.message` 为数组时，按序拼接全部合法的 `text` 消息段（忽略非文本消息段及异常空值，避免将媒体摘要误判为文本）；
 * - 当 `event.message` 缺失或非数组时，回退到可选的 `summary` 字符串字段。
 * 兼容 `philia-rs` 省略 `summary`（`Option<String>`）的场景以及前置 `@`/回复消息段。
 */
export function extractMessageText(event?: Partial<Philia.Event.Message> | null): string {
  if (!event || typeof event !== "object") return ""
  if (Array.isArray(event.message)) {
    let buf = ""
    for (const seg of event.message) {
      if (seg && typeof seg === "object" && seg.type === "text" && typeof seg.data === "string") {
        buf += seg.data
      }
    }
    return buf
  }
  return typeof event.summary === "string" ? event.summary : ""
}

/**
 * 解析群消息发送者展示名：依次回退 `user.card`、`philia-rs` 原始 `member.card`、`user.name`、`member.name` 与发送者 `id`，忽略纯空白群名片与非字符串异常值。
 */
export function resolveDisplayName(event?: CrossLangGroupEvent | null): string {
  if (!event || typeof event !== "object") return ""
  const user = event.user && typeof event.user === "object" ? event.user : undefined
  const member = event.member && typeof event.member === "object" ? event.member : undefined
  const display = pickNonEmptyString(user?.card, member?.card, user?.name, member?.name)
  if (display) return display
  for (const id of [user?.id, member?.id]) {
    if (typeof id === "string" && id.trim()) return id.trim()
    if (typeof id === "number" && Number.isFinite(id)) return String(id)
  }
  return ""
}
