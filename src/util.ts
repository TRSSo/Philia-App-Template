import type * as Philia from "philia/protocol/type"

/**
 * 提取消息事件中的纯文本内容：优先拼接全部 text 消息段，缺失时回退到可选的 summary 字段。
 * 兼容 philia-rs 省略 summary（Option<String>）的场景以及前置 @/回复消息段。
 */
export function extractMessageText(event: Philia.Event.Message): string {
  if (Array.isArray(event.message)) {
    let hasTextSegment = false
    let buf = ""
    for (const seg of event.message) {
      if (seg && seg.type === "text" && typeof seg.data === "string") {
        hasTextSegment = true
        buf += seg.data
      }
    }
    if (hasTextSegment) return buf
  }
  return typeof event.summary === "string" ? event.summary : ""
}

/**
 * 解析群消息发送者展示名：依次回退 user.card、philia-rs 原始 member.card 与 user.name，忽略纯空白群名片。
 */
export function resolveDisplayName(event: Philia.Event.GroupMessage): string {
  const userCard = typeof event.user?.card === "string" ? event.user.card.trim() : ""
  if (userCard) return userCard
  const rawMember = (event as Philia.Event.GroupMessage & { member?: { card?: string } }).member
  const memberCard = typeof rawMember?.card === "string" ? rawMember.card.trim() : ""
  if (memberCard) return memberCard
  return event.user.name
}
