import { createPlugin } from "philia/plugin"
import type * as Philia from "philia/protocol/type"
import { resolveDisplayName } from "../util.js"

/** 通知、请求、定时任务与生命周期回调示例插件 */
export const eventNotice = new createPlugin(
  "事件与生命周期",
  "演示群成员加入、戳一戳、加好友/加群请求、定时任务与启停/连接回调。",
)
  .event<Philia.Event.GroupMember>({ type: "notice", scene: "group_member_add" }, async ctx => {
    const memberName =
      ctx.event.user?.name?.trim() ||
      resolveDisplayName(ctx.event as unknown as Philia.Event.GroupMessage) ||
      ctx.event.user.id
    const groupName = ctx.event.group?.name?.trim() || ctx.event.group.id
    ctx.logger.info(ctx.event.group.id, "新成员加入", ctx.event.user.id)
    await ctx.reply(`欢迎 ${memberName} 加入 ${groupName}！`)
  })
  .event<Philia.Event.GroupPoke>({ type: "notice", scene: "group_poke" }, async ctx => {
    ctx.logger.info(ctx.event.group.id, ctx.event.user.id, "群戳一戳", ctx.event.target?.id)
    if (ctx.event.target?.id === ctx.self.id) await ctx.reply("别戳我啦！")
  })
  .event<Philia.Event.UserPoke>({ type: "notice", scene: "user_poke" }, async ctx => {
    ctx.logger.info(ctx.event.user.id, "私聊戳一戳")
    if (ctx.event.is_self_target) await ctx.reply("收到你的戳一戳！")
  })
  .event<Philia.Event.UserRequest>({ type: "request", scene: "user_add" }, ctx => {
    ctx.logger.info("收到好友请求", ctx.event.user.id, ctx.event.reason ?? "")
    // 按需取消注释以自动审批请求：
    // return ctx.request(true)
  })
  .event<Philia.Event.GroupRequest>({ type: "request", scene: "group_add" }, ctx => {
    ctx.logger.info("收到加群请求", ctx.event.group.id, ctx.event.user.id, ctx.event.reason ?? "")
    // 按需取消注释以自动审批请求：
    // return ctx.request(true)
  })
  .schedule("0 0 0 * * *", ctx => {
    ctx.logger.info("每日定时任务触发，当前连接数:", ctx.ctx_map.size)
  })
  .start(ctx => {
    ctx.logger.info("插件已启动")
  })
  .stop(ctx => {
    ctx.logger.info("插件正在关闭")
  })
  .connect(ctx => {
    ctx.logger.info("机器人已连接:", ctx.self.name, `(${ctx.self.id})`)
  })
  .close(ctx => {
    ctx.logger.info("机器人已断开:", ctx.self.name, `(${ctx.self.id})`)
  })
