import { createPlugin } from "philia/plugin"
import { extractMessageText } from "../util.js"

/** 中间件示例插件，演示优先级排序、耗时统计与短路拦截 */
export const middleware = new createPlugin(
  "消息中间件",
  "记录消息处理耗时，并拦截空消息或 /blocked 命令。",
  -100,
).middleware(async (ctx, next) => {
  if (
    !Array.isArray(ctx.event.message) ||
    !ctx.event.message.some(seg => seg && typeof seg === "object")
  )
    return false
  if (extractMessageText(ctx.event).trim() === "/blocked") {
    ctx.logger.info(ctx.event.user?.id, "已拦截受限命令")
    await ctx.reply("该命令已被中间件拦截。")
    return true
  }

  const start = Date.now()
  const handled = await next()
  ctx.logger.debug(ctx.event.id, `handled=${handled}`, `${Date.now() - start}ms`)
  return handled
})
