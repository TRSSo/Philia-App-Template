import { createPlugin } from "philia/plugin"
import type * as Philia from "philia/protocol/type"

/** 命令示例插件，演示单命令、多别名命令、正则命令与场景限定命令 */
export const command = new createPlugin(
  "命令示例",
  "演示 /echo、/ping、/status、/roll 与群聊限定命令 /群信息。",
)
  .command("echo", async (ctx, args) => {
    await ctx.reply(args || "用法: /echo <内容>")
  })
  .command(["ping", "status"], async (ctx, cmd, args) => {
    const suffix = args ? `: ${args}` : ""
    await ctx.reply(`pong (${cmd})${suffix}`)
  })
  .command(/^roll(?:\s+(\d+))?\s*$/i, async (ctx, match) => {
    const raw = match[1] ? Number.parseInt(match[1], 10) : 6
    const sides = Math.min(1000, Math.max(2, Number.isNaN(raw) ? 6 : raw))
    const value = Math.floor(Math.random() * sides) + 1
    await ctx.reply(`掷出了 ${value} (1-${sides})`)
  })
  .command<Philia.Event.GroupMessage>(
    /^群信息\s*$/,
    async ctx => {
      const groupName = ctx.event.group?.name?.trim() || ctx.event.group.id
      await ctx.reply(`当前群聊: ${groupName} (${ctx.event.group.id})`)
    },
    { scene: "group" },
  )
