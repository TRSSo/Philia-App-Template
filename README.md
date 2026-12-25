# Philia-App-Template

菲莉娅（[Philia](https://github.com/TRSSo/Philia)）通用聊天应用接口标准的官方 TypeScript 应用端插件模板，完整演示函数式插件（`createPlugin`）、类风格插件（`Plugin`）、命令匹配、会话钩子、优先级中间件、通知/请求事件处理、定时任务与生命周期回调，并与 Rust 版宿主 [`TRSSo/philia-rs`](https://github.com/TRSSo/philia-rs) 及模板 [`TRSSo/philia-rs-app-template`](https://github.com/TRSSo/philia-rs-app-template) 保持线协议、配置与功能语义对齐。

详细协议规范与开发指南请参阅 [Philia 官方文档](https://github.com/TRSSo/PhiliaDocs)。

## 环境要求

- [Node.js](https://nodejs.org) `v24` 及以上版本
- [pnpm](https://pnpm.io)
- 已安装的 [`TRSSo/Philia`](https://github.com/TRSSo/Philia) 宿主环境（插件支持挂载于 `<Philia>/plugin/<目录名>` 或 `<Philia>/plugins/<目录名>` 工作区下，亦可通过 `node . tui` -> `📦 插件管理` 一键克隆或初始化）

## 安装与使用

在 `Philia` 根目录终端执行以下命令（也可直接在 `node . tui` 的 `📦 插件管理` 菜单中交互式安装与构建）：

### 1. 部署预编译分支（`lib` 分支，推荐生产使用）

```sh
git clone -b lib --depth 1 https://github.com/TRSSo/Philia-App-Template plugin/template
pnpm i -P
```

### 2. 源码开发模式（`main` / `dev` 分支）

```sh
git clone https://github.com/TRSSo/Philia-App-Template plugin/template
pnpm i
pnpm --dir plugin/template run build
```

编译完成后，启动 `node . tui` 创建应用端项目并选择 `template`（或通过 `node . run Project/App/<项目名>` 前台启动）。

## 目录结构

```text
Philia-App-Template
├── .github/workflows/
│   ├── build.yml              # 自动编译、测试并发布构建产物至 lib 分支
│   └── docs.yml               # 自动生成 TypeDoc 文档并部署至 GitHub Pages
├── src/
│   ├── index.ts               # 包根导出入口（导出 Project、工具函数与内置示例插件）
│   ├── app.ts                 # 应用端项目入口（继承 App.Project，扫描 app/ 目录）
│   ├── util.ts                # 跨 TS/RS 事件文本提取与群名片解析辅助函数
│   └── app/                   # 插件目录（启动时自动扫描顶层 .js 文件）
│       ├── repeater.ts        # 复读机：演示单次 Promise 钩子与持续钩子
│       ├── command.ts         # 命令示例：单命令、多别名命令、正则命令与群聊限定命令
│       ├── class-plugin.ts    # 类插件示例：继承 Plugin 基类与实例上下文
│       ├── middleware.ts      # 中间件示例：高优先级耗时统计与短路拦截
│       └── event-notice.ts    # 事件与生命周期：群通知、请求审批、定时任务与启停回调
├── test/
│   └── template.test.js       # 单元测试、跨 TS/RS 协议兼容测试与 Socket/WebSocket 端到端集成测试
├── package.json
└── tsconfig.json
```

## 项目配置（`config.yml`）

应用端实例配置文件位于 `Project/App/<项目名>/config.yml`（可由 `node . tui` 交互创建，兼容连接 TypeScript `Philia` 或 Rust `philia-rs` 实现端）：

```yaml
id: 01JSRP00000000000000000001
name: template
command:
  prefix: "/"
  split: " "
philia:
  name: TemplateApp
  type: Socket # 可选 Socket | WebSocket
  role: Client # 与实现端互补（实现端为 Server 时此处设为 Client）
  path:
    - ../../Impl/NapCat/Philia # 支持相对路径、Impl/<名称>、tcp://host:port 或 unix:///path/to/sock
```

> **跨 TS/RS 通信提示**：当与 Rust 实现端（`philia-rs`）跨进程联调时，推荐在全平台使用 `WebSocket`（如 `ws://127.0.0.1:2536`）或 `Socket` TCP 模式（`tcp://127.0.0.1:2536`）；在 Linux / macOS 上亦可使用显式文件系统 Unix Domain Socket（`unix:///path/to/Philia`）。

## 内置示例插件一览

| 文件 | 插件名称 | 优先级 | 触发方式 / 事件 | 功能说明 |
| --- | --- | --- | --- | --- |
| `src/app/middleware.ts` | `消息中间件` | `-100` | `message` 中间件 | 过滤空消息段、短路拦截 `/blocked`（兼容无 `summary` 事件），并统计下游处理耗时 |
| `src/app/repeater.ts` | `复读机` | `0` | `/复读 [内容]`、`/复读模式` | 无参数时通过 `ctx.hook.promise()` 等待下一条消息（支持发送“取消”中止）；`/复读模式` 通过 `ctx.hook.set()` 持续复读直至发送“退出”或“取消” |
| `src/app/command.ts` | `命令示例` | `0` | `/echo <内容>`、`/ping `、`/status `、`/roll [面数]`、`/群信息` | 演示字符串命令、多别名数组命令、正则可选参数命令与 `scene: "group"` 场景限定 |
| `src/app/class-plugin.ts` | `群问候` | `0` | 群聊 `/你好 [昵称]` | 演示继承 `Plugin<Event.GroupMessage>` 的面向对象写法，兼容 TS `user.card` 与 Rust `member.card` |
| `src/app/event-notice.ts` | `事件与生命周期` | `0` | `group_member_add`、`group_poke`、`user_poke`、`user_add`、`group_add`、`schedule` | 演示入群欢迎、戳一戳回应、好友/加群请求监听、每日定时任务与 `start`/`stop`/`connect`/`close` 回调 |

> **命令匹配提示**：当 `command.split` 为 `" "` 时，字符串命令（如 `.command("echo", ...)`）与字符串数组命令要求消息中包含命令后的分隔符（如 `/echo 你好`）；对于允许无参数直接触发的命令（如 `/复读`、`/roll`、`/群信息`），推荐使用正则表达式命令（如 `/^复读(?:\s+([\s\S]*))?$/`）。

## 插件编写速览

### 函数式插件（`createPlugin`）

```ts
import { createPlugin } from "philia/plugin"

export const myPlugin = new createPlugin("示例插件", "插件功能描述")
  .command(/^hello(?:\s+(.*))?$/i, async (ctx, match) => {
    const target = match[1]?.trim() || ctx.event.user.name
    await ctx.reply(`Hello, ${target}!`)
  })
```

### 类风格插件（继承 `Plugin`）

```ts
import { Plugin } from "philia/plugin"
import type * as Philia from "philia/protocol/type"

export class MyClassPlugin extends Plugin<Philia.Event.GroupMessage> {
  static plugin = this.createPlugin({
    name: "类插件示例",
    desc: "仅在群聊响应",
    type: "message",
    scene: "group",
    command: { cmd: /^hi$/, method: "sayHi" },
  })

  async sayHi() {
    await this.reply(`Hi, ${this.e.user.card?.trim() || this.e.user.name}!`)
  }
}
```

## 开发与测试命令

在 `Philia` 工作区中完成了依赖安装与宿主构建后，可在插件目录执行：

```sh
pnpm lint     # 使用 Biome 格式化并检查 src/
pnpm compile  # 清理 lib/ 并通过 tsc 编译 TypeScript
pnpm minify   # 使用 @trss/minify 压缩构建产物
pnpm build    # 依次执行 lint -> compile -> minify
pnpm test     # 使用 node:test 运行单元与端到端 RPC 测试
```

## 分支说明

- `main` / `dev`：TypeScript 源码与测试分支。
- `lib`：由 GitHub Actions 自动构建发布的精简运行产物分支（仅保留 `lib/`、`package.json`、`README.md`、`LICENSE`）。
- GitHub Pages：由 GitHub Actions 通过 TypeDoc 自动构建并部署在线 API 文档。

## 开源许可

本项目基于 [LGPL-3.0](./LICENSE) 许可证开源。
