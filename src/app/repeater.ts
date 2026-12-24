import { createPlugin } from "philia/plugin"
import { extractMessageText } from "../util.js"

/** 复读机示例插件，演示单次 Promise 会话钩子与持续钩子 */
export const repeater = new createPlugin(
  "复读机",
  "发送 /复读 [内容] 单次复读，或发送 /复读模式 进入持续复读。",
)
  .command(/^复读(?:\s+([\s\S]*))?$/, async (ctx, match) => {
    let args = match[1]?.trim() ?? ""
    if (!args) {
      await ctx.reply("请发送要复读的内容，发送“取消”可结束。")
      const next = await ctx.hook.promise()
      args = extractMessageText(next.event).trim()
      if (args === "取消") {
        await next.reply("已取消复读。")
        return
      }
      if (!args) return
      ctx.logger.info(next.event.user?.id, "复读", args)
      await next.reply(args)
      return
    }
    ctx.logger.info(ctx.event.user?.id, "复读", args)
    await ctx.reply(args)
  })
  .command(/^复读模式\s*$/, async ctx => {
    await ctx.reply("已进入复读模式，发送“退出”或“取消”结束。")
    ctx.hook.set(async (nextCtx, cancel) => {
      const text = extractMessageText(nextCtx.event).trim()
      if (text === "退出" || text === "取消") {
        cancel()
        await nextCtx.reply("已退出复读模式。")
        return
      }
      if (!text) return
      nextCtx.logger.info(nextCtx.event.user?.id, "复读模式", text)
      await nextCtx.reply(text)
    })
  })
