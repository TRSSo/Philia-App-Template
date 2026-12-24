import { Plugin } from "philia/plugin"
import type * as Philia from "philia/protocol/type"
import { resolveDisplayName } from "../util.js"

/** 类插件示例，演示静态 createPlugin 与按事件创建的实例上下文 */
export class GreetingPlugin extends Plugin<Philia.Event.GroupMessage> {
  static plugin = this.createPlugin({
    name: "群问候",
    desc: "在群聊中发送 /你好 [昵称] 获得问候。",
    type: "message",
    scene: "group",
    command: { cmd: /^你好(?:\s+([\s\S]*))?$/, method: "greet" },
  })

  async greet(match: RegExpMatchArray) {
    const target = match[1]?.trim() || resolveDisplayName(this.e) || "群友"
    const groupName = this.e.group?.name?.trim() || this.e.group?.id || ""
    this.logger.info(this.e.group?.id, this.e.user?.id, "问候", target)
    await this.reply(`你好，${target}！欢迎在 ${groupName} 交流。`)
  }
}
