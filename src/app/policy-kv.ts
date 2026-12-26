import { createPlugin } from "philia/plugin"
import { PermissionLevel } from "philia/plugin/type.js"

/** 持久化与权限示例插件，演示 ctx.kv、ctx.dataDir、ctx.onDispose 与 PermissionLevel */
export const policyKv = new createPlugin(
  "状态与权限示例",
  "演示 /note（写入 kv）、/notes（读取 kv）与仅管理员可用的 /reset-notes。",
)
  .command(
    "note",
    async (ctx, args) => {
      const value = args.trim()
      if (!value) {
        await ctx.reply("用法: /note <内容>")
        return
      }
      const list = ((await ctx.kv?.get<string[]>("notes")) ?? []).slice()
      list.push(value)
      await ctx.kv?.set("notes", list)
      ctx.onDispose?.(() => {
        ctx.logger.debug(`已释放状态与权限示例资源 (${ctx.dataDir})`)
      })
      await ctx.reply(`已记录第 ${list.length} 条备注`)
    },
    { permission: PermissionLevel.User },
  )
  .command(
    /^notes\s*$/,
    async ctx => {
      const list = (await ctx.kv?.get<string[]>("notes")) ?? []
      if (!list.length) {
        await ctx.reply("暂无备注")
        return
      }
      await ctx.reply(list.map((item, idx) => `${idx + 1}. ${item}`).join("\n"))
    },
    { permission: PermissionLevel.User },
  )
  .command(
    /^reset-notes\s*$/,
    async ctx => {
      await ctx.kv?.delete("notes")
      await ctx.reply("已清空备注")
    },
    { permission: PermissionLevel.Admin },
  )
