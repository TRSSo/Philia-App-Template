import assert from "node:assert/strict"
import fs from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import * as Philia from "philia/project/project/philia.js"
import { createAPI } from "philia/protocol/common"
import { Project as AppProject } from "../lib/app.js"
import {
  command,
  eventNotice,
  extractMessageText,
  GreetingPlugin,
  middleware,
  Project,
  repeater,
  resolveDisplayName,
} from "../lib/index.js"

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolve(port)))
    })
    srv.on("error", reject)
  })
}

async function makeLoadedProject(t) {
  const project = new Project({
    id: "template-unit",
    name: "TemplateUnit",
    command: { prefix: "/", split: " " },
    philia: {
      name: "Philia",
      type: "WebSocket",
      role: "Client",
      path: ["ws://127.0.0.1:25999"],
      opts: { reconnect: false },
    },
  })
  const sent = []
  const requests = []
  const client = { id: "mock-client-1" }
  const self = { id: "bot-1", name: "PhiliaBot" }
  const api = {
    sendMsg: async params => {
      sent.push(params)
      return { id: `msg-${sent.length}`, time: 1755404533 }
    },
    setRequest: async params => {
      requests.push(params)
    },
    getSelfInfo: async () => self,
  }
  project.ctx_map.set(client, { client, api, self, logger: project.logger })
  await project.plugin.load()
  t.after(() => project.plugin.cancelSchedule())
  return { project, client, self, sent, requests }
}

function makeMessage({
  id = "m1",
  scene = "user",
  uid = "u1",
  uname = "Alice",
  card = "AliceCard",
  gid = "g1",
  gname = "开发交流群",
  text = "",
  message,
  omitSummary = false,
} = {}) {
  const ev = {
    id,
    type: "message",
    scene,
    time: 1755404533,
    user: scene === "group" ? { id: uid, name: uname, card } : { id: uid, name: uname },
    message: message ?? [{ type: "text", data: text }],
  }
  if (!omitSummary) ev.summary = text
  if (scene === "group") ev.group = { id: gid, name: gname }
  return ev
}

test("index.js re-exports Project, utility helpers, and all built-in template plugins", async t => {
  assert.equal(Project, AppProject)
  assert.equal(typeof extractMessageText, "function")
  assert.equal(typeof resolveDisplayName, "function")
  assert.equal(repeater.plugin.name, "复读机")
  assert.equal(command.plugin.name, "命令示例")
  assert.equal(GreetingPlugin.plugin.name, "群问候")
  assert.equal(middleware.plugin.name, "消息中间件")
  assert.equal(eventNotice.plugin.name, "事件与生命周期")

  const { project } = await makeLoadedProject(t)
  assert.equal(project.plugin.middleware[0].plugin.name, "消息中间件")
  assert.equal(project.plugin.schedule.length, 1)
  assert.equal(project.plugin.start.length, 1)
  assert.equal(project.plugin.stop.length, 1)
  assert.equal(project.plugin.connect.length, 1)
  assert.equal(project.plugin.close.length, 1)
})

test("repeater plugin supports direct repeat, zero-arg interactive hook, cancel, and continuous mode", async t => {
  const { project, client, sent } = await makeLoadedProject(t)

  assert.equal(await project.event.handle(makeMessage({ text: "/复读 你好世界" }), client), true)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "你好世界" })

  // Zero-argument '/复读' (without trailing space) triggers interactive hook.promise()
  const p1 = project.event.handle(makeMessage({ text: "/复读" }), client)
  await new Promise(r => setImmediate(r))
  assert.deepEqual(sent.pop(), {
    scene: "user",
    id: "u1",
    data: "请发送要复读的内容，发送“取消”可结束。",
  })
  assert.equal(project.event.hooks.size, 1)

  await project.event.handle(makeMessage({ text: "交互复读内容" }), client)
  await p1
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "交互复读内容" })
  assert.equal(project.event.hooks.size, 0)

  // Cancel interactive repeat
  const p2 = project.event.handle(makeMessage({ text: "/复读" }), client)
  await new Promise(r => setImmediate(r))
  sent.pop()
  await project.event.handle(makeMessage({ text: "取消" }), client)
  await p2
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "已取消复读。" })
  assert.equal(project.event.hooks.size, 0)

  // Continuous repeat mode via hook.set + cancel()
  await project.event.handle(makeMessage({ text: "/复读模式" }), client)
  assert.deepEqual(sent.pop(), {
    scene: "user",
    id: "u1",
    data: "已进入复读模式，发送“退出”或“取消”结束。",
  })
  assert.equal(project.event.hooks.size, 1)

  await project.event.handle(makeMessage({ text: "第一句" }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "第一句" })
  await project.event.handle(makeMessage({ text: "第二句" }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "第二句" })

  await project.event.handle(makeMessage({ text: "退出" }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "已退出复读模式。" })
  assert.equal(project.event.hooks.size, 0)
})

test("command and class-plugin handle single, multi-alias, regex, and group-scoped commands", async t => {
  const { project, client, sent } = await makeLoadedProject(t)

  await project.event.handle(makeMessage({ text: "/echo hello philia" }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "hello philia" })

  await project.event.handle(makeMessage({ text: "/ping ok" }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "pong (ping): ok" })

  await project.event.handle(makeMessage({ text: "/status " }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "pong (status)" })

  await project.event.handle(makeMessage({ text: "/roll" }), client)
  assert.match(String(sent.pop().data), /^掷出了 ([1-6]) \(1-6\)$/)

  await project.event.handle(makeMessage({ text: "/roll 20" }), client)
  assert.match(String(sent.pop().data), /^掷出了 (\d+) \(1-20\)$/)

  // Group-only commands are ignored in private chat
  assert.equal(
    await project.event.handle(makeMessage({ scene: "user", text: "/群信息" }), client),
    false,
  )
  assert.equal(
    await project.event.handle(makeMessage({ scene: "user", text: "/你好" }), client),
    false,
  )

  // Group-only commands succeed in group chat
  assert.equal(
    await project.event.handle(makeMessage({ scene: "group", text: "/群信息" }), client),
    true,
  )
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g1",
    data: "当前群聊: 开发交流群 (g1)",
  })

  assert.equal(
    await project.event.handle(makeMessage({ scene: "group", text: "/你好" }), client),
    true,
  )
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g1",
    data: "你好，AliceCard！欢迎在 开发交流群 交流。",
  })

  assert.equal(
    await project.event.handle(makeMessage({ scene: "group", text: "/你好 菲莉娅" }), client),
    true,
  )
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g1",
    data: "你好，菲莉娅！欢迎在 开发交流群 交流。",
  })
})

test("middleware filters empty messages and short-circuits /blocked", async t => {
  const { project, client, sent } = await makeLoadedProject(t)

  assert.equal(
    await project.event.handle(makeMessage({ text: "/echo ignored", message: [] }), client),
    false,
  )
  assert.equal(sent.length, 0)

  assert.equal(await project.event.handle(makeMessage({ text: "/blocked" }), client), true)
  assert.deepEqual(sent.pop(), {
    scene: "user",
    id: "u1",
    data: "该命令已被中间件拦截。",
  })
})

test("cross-TS/RS compatibility: handles omitted summary, mention-prefixed /blocked, whitespace cards, and philia-rs member.card", async t => {
  const { project, client, sent } = await makeLoadedProject(t)

  // 1. Omitted summary + leading mention segment on /blocked
  assert.equal(
    await project.event.handle(
      makeMessage({
        omitSummary: true,
        message: [
          { type: "mention", target: "user", data: { id: "bot-1", name: "PhiliaBot" } },
          { type: "text", data: " /blocked " },
        ],
      }),
      client,
    ),
    true,
  )
  assert.deepEqual(sent.pop(), {
    scene: "user",
    id: "u1",
    data: "该命令已被中间件拦截。",
  })

  // 2. Omitted summary during interactive /复读 hook and /复读模式 hook
  const pInteractive = project.event.handle(
    makeMessage({ text: "/复读", omitSummary: true }),
    client,
  )
  await new Promise(r => setImmediate(r))
  sent.pop()

  await project.event.handle(
    makeMessage({ text: "无summary复读", omitSummary: true }),
    client,
  )
  await pInteractive
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "无summary复读" })

  await project.event.handle(makeMessage({ text: "/复读模式", omitSummary: true }), client)
  sent.pop()
  await project.event.handle(makeMessage({ text: "持续无summary", omitSummary: true }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "持续无summary" })
  await project.event.handle(makeMessage({ text: "取消", omitSummary: true }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "已退出复读模式。" })

  // 3. Whitespace-only card falls back cleanly, and philia-rs member.card is honored
  await project.event.handle(
    makeMessage({ scene: "group", uname: "FallbackUser", card: "   ", text: "/你好" }),
    client,
  )
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g1",
    data: "你好，FallbackUser！欢迎在 开发交流群 交流。",
  })

  await project.event.handle(
    {
      id: "rs-group-1",
      type: "message",
      scene: "group",
      time: 1755404533,
      user: { id: "u9", name: "RsUser" },
      group: { id: "g1", name: "开发交流群" },
      member: { id: "u9", name: "RsUser", card: "RustMemberCard", role: "admin" },
      message: [{ type: "text", data: "/你好" }],
    },
    client,
  )
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g1",
    data: "你好，RustMemberCard！欢迎在 开发交流群 交流。",
  })
})

test("eventNotice handles notice/request events and lifecycle callbacks cleanly", async t => {
  const { project, client, self, sent } = await makeLoadedProject(t)

  await project.event.handle(
    {
      id: "n1",
      type: "notice",
      scene: "group_member_add",
      time: 1,
      user: { id: "u2", name: "Bob", card: "" },
      group: { id: "g1", name: "开发交流群" },
    },
    client,
  )
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g1",
    data: "欢迎 Bob 加入 开发交流群！",
  })

  await project.event.handle(
    {
      id: "n2",
      type: "notice",
      scene: "group_poke",
      time: 2,
      user: { id: "u2", name: "Bob", card: "" },
      group: { id: "g1", name: "开发交流群" },
      target: { id: self.id, name: self.name, card: "" },
    },
    client,
  )
  assert.deepEqual(sent.pop(), { scene: "group", id: "g1", data: "别戳我啦！" })

  await project.event.handle(
    {
      id: "n3",
      type: "notice",
      scene: "user_poke",
      time: 3,
      user: { id: "u2", name: "Bob" },
      is_self_target: true,
    },
    client,
  )
  assert.deepEqual(sent.pop(), { scene: "user", id: "u2", data: "收到你的戳一戳！" })

  assert.equal(
    await project.event.handle(
      {
        id: "r1",
        type: "request",
        scene: "user_add",
        time: 4,
        user: { id: "u3", name: "Carol" },
        state: "pending",
        reason: "你好",
      },
      client,
    ),
    true,
  )

  const baseCtx = project.ctx_map.get(client)
  await project.plugin.execStart()
  await project.plugin.execConnect(baseCtx)
  await project.plugin.execClose(baseCtx)
  await project.plugin.execStop()
  assert.equal(project.plugin.schedule[0].job.nextInvocation(), null)
})

test("Project runs end-to-end over live Philia WebSocket and relative Socket RPC", {
  timeout: 15000,
}, async t => {
  // 1. WebSocket RPC E2E
  const port = await getFreePort()
  let connectedClient = null
  const { promise: subscribed, resolve: markSubscribed } = Promise.withResolvers()
  const { promise: gotReply, resolve: markReply } = Promise.withResolvers()

  const impl = new Philia.Project(
    {
      name: "Philia",
      type: "WebSocket",
      role: "Server",
      path: port,
      opts: {
        connected_fn: cli => {
          connectedClient = cli
        },
      },
    },
    {
      getSelfInfo: () => ({ id: "bot-e2e", name: "E2EBot" }),
      receiveEvent: ({ event }) => {
        const list = Array.isArray(event) ? event : [event]
        markSubscribed(list)
        return list
      },
      sendMsg: params => {
        markReply(params)
        return { id: "reply-e2e", time: 1755404533 }
      },
    },
  )

  const app = new Project({
    id: "template-e2e",
    name: "TemplateE2E",
    command: { prefix: "/", split: " " },
    philia: {
      name: "TemplateApp",
      type: "WebSocket",
      role: "Client",
      path: [`ws://127.0.0.1:${port}`],
      opts: { reconnect: false },
    },
  })

  try {
    await impl.start()
    await app.start()
    const subs = await subscribed
    assert.equal(subs.length, 3)
    assert.ok(connectedClient)

    const implApi = createAPI(connectedClient)
    await implApi.handle(
      makeMessage({
        scene: "group",
        gid: "g888",
        gname: "集成测试群",
        text: "/复读 端到端链路正常",
        omitSummary: true,
      }),
    )

    const reply = await gotReply
    assert.deepEqual(reply, {
      scene: "group",
      id: "g888",
      data: "端到端链路正常",
    })
  } finally {
    await app.stop()
    await impl.stop()
  }

  // 2. Relative ../../Impl/<Name>/Philia Socket Client E2E (matching README config.yml)
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "philia-tpl-sock-"))
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }))
  const implDir = path.join(tmpRoot, "Project", "Impl", "NapCat")
  const appDir = path.join(tmpRoot, "Project", "App", "Template")
  await fs.mkdir(implDir, { recursive: true })
  await fs.mkdir(appDir, { recursive: true })

  let sockClient = null
  const { promise: sockSubscribed, resolve: markSockSubscribed } = Promise.withResolvers()
  const { promise: gotSockReply, resolve: markSockReply } = Promise.withResolvers()

  const sockImpl = new Philia.Project(
    {
      name: "Philia",
      type: "Socket",
      role: "Server",
      path: path.join(implDir, "Philia"),
      opts: {
        connected_fn: cli => {
          sockClient = cli
        },
      },
    },
    {
      getSelfInfo: () => ({ id: "bot-sock", name: "SockBot" }),
      receiveEvent: ({ event }) => {
        const list = Array.isArray(event) ? event : [event]
        markSockSubscribed(list)
        return list
      },
      sendMsg: params => {
        markSockReply(params)
        return { id: "reply-sock", time: 1755404533 }
      },
    },
  )

  const cwd = process.cwd()
  process.chdir(appDir)
  try {
    const sockApp = new Project({
      id: "template-sock",
      name: "template",
      command: { prefix: "/", split: " " },
      philia: {
        name: "TemplateApp",
        type: "Socket",
        role: "Client",
        path: ["../../Impl/NapCat/Philia"],
        opts: { reconnect: false },
      },
    })
    await sockImpl.start()
    try {
      await sockApp.start()
      try {
        await sockSubscribed
        assert.ok(sockClient)
        const sockApi = createAPI(sockClient)
        await sockApi.handle({
          id: "rs-sock-1",
          type: "message",
          scene: "group",
          time: 1755404533,
          user: { id: "u7", name: "User7" },
          group: { id: "g777", name: "Socket群" },
          member: { id: "u7", name: "User7", card: "SocketCard" },
          message: [{ type: "text", data: "/你好" }],
        })
        assert.deepEqual(await gotSockReply, {
          scene: "group",
          id: "g777",
          data: "你好，SocketCard！欢迎在 Socket群 交流。",
        })
      } finally {
        await sockApp.stop()
      }
    } finally {
      await sockImpl.stop()
    }
  } finally {
    process.chdir(cwd)
  }
})
