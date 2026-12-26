import assert from "node:assert/strict"
import fs from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import * as Philia from "philia/project/project/philia.js"
import * as ProtocolCommon from "philia/protocol/common"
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
import * as UtilModule from "../lib/util.js"

const { createAPI } = ProtocolCommon
const UNIT_TIMEOUT_MS = 5000
const E2E_TIMEOUT_MS = 10000
const RPC_STEP_DEADLINE_MS = 3000
const FILE_WATCHDOG_MS = Number(process.env.PHILIA_TEMPLATE_TEST_WATCHDOG_MS) || 30000

// Last-resort unref'd process watchdog so leaked handles can never stall CI indefinitely.
const fileWatchdog = setTimeout(() => {
  const active =
    typeof process.getActiveResourcesInfo === "function" ? process.getActiveResourcesInfo() : []
  console.error(
    `[template.test.js] Hard watchdog expired after ${FILE_WATCHDOG_MS}ms; active resources: ${JSON.stringify(active)}`,
  )
  process.exit(1)
}, FILE_WATCHDOG_MS)
fileWatchdog.unref()

const HOST_CAPABILITIES = {
  resolveSocketClientPath: typeof Philia.Project.resolveSocketClientPath === "function",
  normalizeEvent: typeof ProtocolCommon.normalizeEvent === "function",
}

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

/**
 * Race an async operation against an explicit deadline timer and optional test AbortSignal.
 */
function withDeadline(
  promise,
  { timeoutMs = RPC_STEP_DEADLINE_MS, signal, label = "operation", getDiagnostic } = {},
) {
  if (signal?.aborted) {
    const suffix = getDiagnostic ? ` (${getDiagnostic()})` : ""
    return Promise.reject(new Error(`${label} aborted before completion${suffix}`))
  }

  let timer
  let onAbort
  const guard = new Promise((_, reject) => {
    const fail = reason => {
      const diag = getDiagnostic ? ` [${getDiagnostic()}]` : ""
      reject(new Error(`${label} ${reason}${diag}`))
    }
    timer = setTimeout(() => fail(`timed out after ${timeoutMs}ms`), timeoutMs)
    timer.unref()
    if (signal) {
      onAbort = () => fail("aborted by test runner signal")
      signal.addEventListener("abort", onAbort, { once: true })
    }
  })

  return Promise.race([promise, guard]).finally(() => {
    clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener("abort", onAbort)
  })
}

/**
 * Guarantee cleanup of App.Project or Philia.Project instances across normal completion,
 * thrown errors, t.after(), and test-timeout AbortSignal cancellation.
 */
function trackProject(t, instance) {
  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    try {
      instance?.plugin?.cancelSchedule?.()
    } catch {}
    const transport = instance?.philia ?? instance
    if (transport?.clients) {
      for (const cli of transport.clients) {
        try {
          cli.forceClose?.()
        } catch {}
      }
    }
    try {
      await instance?.stop?.()
    } catch {}
  }

  const onAbort = () => {
    void cleanup()
  }
  t.signal?.addEventListener("abort", onAbort, { once: true })
  t.after(async () => {
    t.signal?.removeEventListener("abort", onAbort)
    await cleanup()
  })
  return cleanup
}

/**
 * Wait for an App.Project RPC client to connect and complete event subscription, failing fast
 * immediately if the underlying transport fails initial connection or starts a reconnect loop
 * instead of silently hanging until the test timeout.
 */
async function waitForClientSubscription(
  app,
  subscribedPromise,
  { signal, timeoutMs = RPC_STEP_DEADLINE_MS, label = "RPC event subscription" } = {},
) {
  const clients = [...(app.philia?.clients ?? [])]
  const describeClients = () =>
    clients
      .map(
        cli =>
          `target=${JSON.stringify(cli.path)} open=${Boolean(cli.open)} reconnecting=${Boolean(cli.reconnect_timeout)}`,
      )
      .join(", ") || "no clients registered"

  for (const cli of clients) {
    if (
      !cli.open &&
      (cli.reconnect_timeout !== undefined ||
        cli.event?.destroyed === true ||
        cli.event?.readyState === 3)
    ) {
      throw new Error(
        `${label} failed fast: client failed initial connection (${describeClients()}; host capabilities: ${JSON.stringify(HOST_CAPABILITIES)})`,
      )
    }
  }

  const cleanups = []
  const transportFailure = new Promise((_, reject) => {
    for (const cli of clients) {
      if (cli.open || !cli.event?.once) continue
      const onError = err => {
        reject(
          new Error(
            `${label} failed fast on transport error for target ${JSON.stringify(cli.path)}: ${err?.message ?? err}`,
          ),
        )
      }
      const onClose = () => {
        if (!cli.open) {
          reject(
            new Error(
              `${label} failed fast: transport closed before handshake completed (${describeClients()})`,
            ),
          )
        }
      }
      cli.event.once("error", onError)
      cli.event.once("handshakeError", onError)
      cli.event.once("close", onClose)
      cleanups.push(() => {
        cli.event.off?.("error", onError)
        cli.event.off?.("handshakeError", onError)
        cli.event.off?.("close", onClose)
      })
    }
  })

  try {
    return await withDeadline(Promise.race([subscribedPromise, transportFailure]), {
      timeoutMs,
      signal,
      label,
      getDiagnostic: () =>
        `${describeClients()}; host capabilities: ${JSON.stringify(HOST_CAPABILITIES)}`,
    })
  } finally {
    for (const fn of cleanups) fn()
  }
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
    },
  })
  trackProject(t, project)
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
  summary,
  omitSummary = false,
} = {}) {
  const ev = {
    id,
    type: "message",
    scene,
    time: 1755404533,
    user: scene === "group" ? { id: uid, name: uname, card } : { id: uid, name: uname },
    message: message !== undefined ? message : [{ type: "text", data: text }],
  }
  if (!omitSummary) ev.summary = summary !== undefined ? summary : text
  if (scene === "group") ev.group = { id: gid, name: gname }
  return ev
}

test("index.js and subpath modules export Project, utility helpers, and all built-in template plugins", {
  timeout: UNIT_TIMEOUT_MS,
}, async t => {
  assert.equal(Project, AppProject)
  assert.equal(extractMessageText, UtilModule.extractMessageText)
  assert.equal(resolveDisplayName, UtilModule.resolveDisplayName)
  assert.equal(typeof extractMessageText, "function")
  assert.equal(typeof resolveDisplayName, "function")
  assert.equal(repeater.plugin.name, "复读机")
  assert.equal(command.plugin.name, "命令示例")
  assert.equal(GreetingPlugin.plugin.name, "群问候")
  assert.equal(middleware.plugin.name, "消息中间件")
  assert.equal(middleware.plugin.priority, -100)
  assert.equal(eventNotice.plugin.name, "事件与生命周期")

  const { project } = await makeLoadedProject(t)
  assert.equal(project.plugin.middleware[0].plugin.name, "消息中间件")
  assert.equal(project.plugin.schedule.length, 1)
  assert.equal(project.plugin.start.length, 1)
  assert.equal(project.plugin.stop.length, 1)
  assert.equal(project.plugin.connect.length, 1)
  assert.equal(project.plugin.close.length, 1)
})

test("extractMessageText and resolveDisplayName handle nullish values, non-strings, emoji surrogate pairs, media summaries, and member/user precedence", {
  timeout: UNIT_TIMEOUT_MS,
}, () => {
  // extractMessageText edge cases
  assert.equal(extractMessageText(null), "")
  assert.equal(extractMessageText(undefined), "")
  assert.equal(extractMessageText("invalid"), "")
  assert.equal(extractMessageText({}), "")
  assert.equal(extractMessageText({ summary: 12345 }), "")

  // Summary fallback applies only when event.message is omitted / non-array
  assert.equal(extractMessageText({ summary: "summary-fallback" }), "summary-fallback")
  assert.equal(
    extractMessageText({ message: null, summary: "null-message-fallback" }),
    "null-message-fallback",
  )

  // Empty or media-only segment arrays must NOT leak media/stale summary strings
  assert.equal(extractMessageText({ message: [], summary: "/blocked" }), "")
  assert.equal(
    extractMessageText({
      message: [{ type: "image", name: "pic.png", data: "https://example.invalid/pic.png" }],
      summary: "[图片: pic.png]",
    }),
    "",
  )

  // Malformed segments, non-string data, surrogate pairs, ZWJ emoji, and multiline segments
  assert.equal(
    extractMessageText({
      message: [
        null,
        undefined,
        42,
        { type: "mention", target: "user", data: "bot-1" },
        { type: "text", data: null },
        { type: "text", data: 999 },
        { type: "text", data: "你好👋🏽" },
        { type: "text", data: "" },
        { type: "text", data: "\n👨‍👩‍👧‍👦✨" },
      ],
    }),
    "你好👋🏽\n👨‍👩‍👧‍👦✨",
  )

  // resolveDisplayName edge cases
  assert.equal(resolveDisplayName(null), "")
  assert.equal(resolveDisplayName(undefined), "")
  assert.equal(resolveDisplayName("invalid"), "")
  assert.equal(resolveDisplayName({}), "")

  // user.card takes precedence over member.card when non-blank
  assert.equal(
    resolveDisplayName({
      user: { id: "u1", name: "UserNick", card: "  UserCard  " },
      member: { id: "u1", name: "MemberNick", card: "MemberCard" },
    }),
    "UserCard",
  )

  // ASCII/Unicode whitespace-only or non-string user.card falls back to member.card
  assert.equal(
    resolveDisplayName({
      user: { id: "u1", name: "UserNick", card: " \t\n\u3000 " },
      member: { id: "u1", name: "MemberNick", card: " 🐱RustCard✨ " },
    }),
    "🐱RustCard✨",
  )
  assert.equal(
    resolveDisplayName({
      user: { id: "u1", name: "UserNick", card: 123 },
      member: { id: "u1", name: "MemberNick", card: "TypedFallbackCard" },
    }),
    "TypedFallbackCard",
  )

  // Both cards blank -> user.name -> member.name -> user.id -> member.id
  assert.equal(
    resolveDisplayName({
      user: { id: "u1", name: "  Alice👩‍💻  ", card: "" },
      member: { id: "u1", name: "MemberAlice", card: "   " },
    }),
    "Alice👩‍💻",
  )
  assert.equal(
    resolveDisplayName({
      user: { id: "u1", name: "   ", card: "" },
      member: { id: "u1", name: "MemberOnlyName", card: "" },
    }),
    "MemberOnlyName",
  )
  assert.equal(
    resolveDisplayName({
      user: { id: "u-id-fallback", name: "", card: "" },
      member: null,
    }),
    "u-id-fallback",
  )
  assert.equal(
    resolveDisplayName({
      user: { id: "  ", name: "" },
      member: { id: 10086, name: "" },
    }),
    "10086",
  )
})

test("repeater plugin supports direct repeat, emoji/multiline text, interactive hook, media-only ignore, and continuous mode", {
  timeout: UNIT_TIMEOUT_MS,
}, async t => {
  const { project, client, sent } = await makeLoadedProject(t)

  assert.equal(
    await project.event.handle(makeMessage({ text: "/复读 你好👋🏽\n第二行👨‍👩‍👧‍👦" }), client),
    true,
  )
  assert.deepEqual(sent.pop(), {
    scene: "user",
    id: "u1",
    data: "你好👋🏽\n第二行👨‍👩‍👧‍👦",
  })

  // Zero-argument '/复读' triggers interactive hook.promise()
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

  // Cancel interactive repeat (including leading mention + surrounding whitespace)
  const p2 = project.event.handle(makeMessage({ text: "/复读   " }), client)
  await new Promise(r => setImmediate(r))
  sent.pop()
  await project.event.handle(
    makeMessage({
      message: [
        { type: "mention", target: "user", data: "bot-1" },
        { type: "text", data: " 取消 " },
      ],
      summary: "@PhiliaBot 取消",
    }),
    client,
  )
  await p2
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "已取消复读。" })
  assert.equal(project.event.hooks.size, 0)

  // Media-only reply during interactive hook does not repeat "[图片]" summary or send empty msg
  const pMedia = project.event.handle(makeMessage({ text: "/复读" }), client)
  await new Promise(r => setImmediate(r))
  sent.pop()
  await project.event.handle(
    makeMessage({
      message: [{ type: "image", name: "a.png", data: "https://example.invalid/a.png" }],
      summary: "[图片: a.png]",
    }),
    client,
  )
  await pMedia
  assert.equal(sent.length, 0)
  assert.equal(project.event.hooks.size, 0)

  // Continuous repeat mode via hook.set + cancel() (with trailing space on command)
  await project.event.handle(makeMessage({ text: "/复读模式 " }), client)
  assert.deepEqual(sent.pop(), {
    scene: "user",
    id: "u1",
    data: "已进入复读模式，发送“退出”或“取消”结束。",
  })
  assert.equal(project.event.hooks.size, 1)

  await project.event.handle(makeMessage({ text: "第一句" }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "第一句" })

  // Media-only message mid-session is ignored without sending "[图片]" or exiting mode
  await project.event.handle(
    makeMessage({
      message: [{ type: "image", name: "b.png", data: "https://example.invalid/b.png" }],
      summary: "[图片: b.png]",
    }),
    client,
  )
  assert.equal(sent.length, 0)
  assert.equal(project.event.hooks.size, 1)

  await project.event.handle(makeMessage({ text: "第二句" }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "第二句" })

  await project.event.handle(makeMessage({ text: "退出" }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "已退出复读模式。" })
  assert.equal(project.event.hooks.size, 0)
})

test("command and class-plugin handle single, multi-alias, clamped regex, trailing newlines, and group-scoped commands", {
  timeout: UNIT_TIMEOUT_MS,
}, async t => {
  const { project, client, sent } = await makeLoadedProject(t)

  await project.event.handle(makeMessage({ text: "/echo hello philia" }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "hello philia" })

  await project.event.handle(makeMessage({ text: "/echo " }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "用法: /echo <内容>" })

  await project.event.handle(makeMessage({ text: "/ping ok" }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "pong (ping): ok" })

  await project.event.handle(makeMessage({ text: "/status " }), client)
  assert.deepEqual(sent.pop(), { scene: "user", id: "u1", data: "pong (status)" })

  await project.event.handle(makeMessage({ text: "/roll " }), client)
  assert.match(String(sent.pop().data), /^掷出了 ([1-6]) \(1-6\)$/)

  await project.event.handle(makeMessage({ text: "/roll 20" }), client)
  assert.match(String(sent.pop().data), /^掷出了 (\d+) \(1-20\)$/)

  // Lower/upper bound clamping on /roll (0 -> 2, 9999 -> 1000)
  await project.event.handle(makeMessage({ text: "/roll 0" }), client)
  assert.match(String(sent.pop().data), /^掷出了 ([1-2]) \(1-2\)$/)

  await project.event.handle(makeMessage({ text: "/roll 9999" }), client)
  assert.match(String(sent.pop().data), /^掷出了 (\d+) \(1-1000\)$/)

  // Group-only commands are ignored in private chat
  assert.equal(
    await project.event.handle(makeMessage({ scene: "user", text: "/群信息" }), client),
    false,
  )
  assert.equal(
    await project.event.handle(makeMessage({ scene: "user", text: "/你好" }), client),
    false,
  )

  // Group-only commands succeed in group chat (including trailing space/newline and blank group name fallback)
  assert.equal(
    await project.event.handle(makeMessage({ scene: "group", text: "/群信息 " }), client),
    true,
  )
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g1",
    data: "当前群聊: 开发交流群 (g1)",
  })

  assert.equal(
    await project.event.handle(
      makeMessage({ scene: "group", gid: "g-uncached", gname: "   ", text: "/群信息" }),
      client,
    ),
    true,
  )
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g-uncached",
    data: "当前群聊: g-uncached (g-uncached)",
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
    await project.event.handle(makeMessage({ scene: "group", text: "/你好 菲莉娅✨\n" }), client),
    true,
  )
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g1",
    data: "你好，菲莉娅✨！欢迎在 开发交流群 交流。",
  })

  assert.equal(
    await project.event.handle(
      makeMessage({
        scene: "group",
        gid: "g2",
        gname: "",
        card: "",
        uname: "Bob",
        text: "/你好   \n",
      }),
      client,
    ),
    true,
  )
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g2",
    data: "你好，Bob！欢迎在 g2 交流。",
  })
})

test("middleware filters empty or malformed message arrays, ignores media summaries, and short-circuits /blocked", {
  timeout: UNIT_TIMEOUT_MS,
}, async t => {
  const { project, client, sent } = await makeLoadedProject(t)

  assert.equal(
    await project.event.handle(makeMessage({ text: "/echo ignored", message: [] }), client),
    false,
  )
  assert.equal(
    await project.event.handle(makeMessage({ text: "/echo ignored", message: null }), client),
    false,
  )
  assert.equal(
    await project.event.handle(
      makeMessage({ text: "/echo ignored", message: "not-an-array" }),
      client,
    ),
    false,
  )
  assert.equal(
    await project.event.handle(
      makeMessage({ text: "/echo ignored", message: [null, undefined] }),
      client,
    ),
    false,
  )
  // Image segment whose summary happens to equal "/blocked" must NOT trigger text command block
  assert.equal(
    await project.event.handle(
      makeMessage({
        message: [{ type: "image", name: "x.png", data: "https://example.invalid/x.png" }],
        summary: "/blocked",
      }),
      client,
    ),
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

test("cross-TS/RS compatibility: handles omitted summary, mention-prefixed /blocked, whitespace cards, and philia-rs member.card", {
  timeout: UNIT_TIMEOUT_MS,
}, async t => {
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

  await project.event.handle(makeMessage({ text: "无summary复读", omitSummary: true }), client)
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

  const rsGroupEvent = {
    id: "rs-group-1",
    type: "message",
    scene: "group",
    time: 1755404533,
    user: { id: "u9", name: "RsUser" },
    group: { id: "g1", name: "开发交流群" },
    member: { id: "u9", name: "RsUser", card: "RustMemberCard", role: "admin" },
    message: [{ type: "text", data: "/你好" }],
  }
  await project.event.handle(rsGroupEvent, client)
  assert.deepEqual(sent.pop(), {
    scene: "group",
    id: "g1",
    data: "你好，RustMemberCard！欢迎在 开发交流群 交流。",
  })
  if (HOST_CAPABILITIES.normalizeEvent) {
    assert.equal(rsGroupEvent.summary, "/你好")
    assert.equal(rsGroupEvent.user.card, "RustMemberCard")
  }
})

test("eventNotice handles notice/request events, non-self pokes, and lifecycle callbacks cleanly", {
  timeout: UNIT_TIMEOUT_MS,
}, async t => {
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

  // Non-self group_poke and user_poke do not emit replies
  await project.event.handle(
    {
      id: "n2-other",
      type: "notice",
      scene: "group_poke",
      time: 2,
      user: { id: "u2", name: "Bob", card: "" },
      group: { id: "g1", name: "开发交流群" },
      target: { id: "other-user", name: "Other", card: "" },
    },
    client,
  )
  assert.equal(sent.length, 0)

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
      id: "n3-other",
      type: "notice",
      scene: "user_poke",
      time: 3,
      user: { id: "u2", name: "Bob" },
      is_self_target: false,
    },
    client,
  )
  assert.equal(sent.length, 0)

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

  assert.equal(
    await project.event.handle(
      {
        id: "r2",
        type: "request",
        scene: "group_add",
        time: 5,
        user: { id: "u4", name: "Dave" },
        group: { id: "g1", name: "开发交流群" },
        state: "pending",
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

test("Project runs end-to-end over live Philia WebSocket RPC", {
  timeout: E2E_TIMEOUT_MS,
}, async t => {
  const port = await getFreePort()
  let connectedClient = null
  const { promise: subscribed, resolve: markSubscribed } = Promise.withResolvers()
  const replies = []
  let replyWaiter = null
  const nextReply = label =>
    withDeadline(
      new Promise(resolve => {
        if (replies.length) resolve(replies.shift())
        else replyWaiter = resolve
      }),
      { signal: t.signal, label },
    )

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
        if (replyWaiter) {
          const resolve = replyWaiter
          replyWaiter = null
          resolve(params)
        } else {
          replies.push(params)
        }
        return { id: "reply-e2e", time: 1755404533 }
      },
    },
  )
  const stopImpl = trackProject(t, impl)

  const app = new Project({
    id: "template-e2e",
    name: "TemplateE2E",
    command: { prefix: "/", split: " " },
    philia: {
      name: "TemplateApp",
      type: "WebSocket",
      role: "Client",
      path: [`ws://127.0.0.1:${port}`],
    },
  })
  const stopApp = trackProject(t, app)

  try {
    await withDeadline(impl.start(), { signal: t.signal, label: "WebSocket impl.start()" })
    await withDeadline(app.start(), { signal: t.signal, label: "WebSocket app.start()" })
    const subs = await waitForClientSubscription(app, subscribed, {
      signal: t.signal,
      label: "WebSocket subscription",
    })
    assert.equal(subs.length, 3)
    assert.ok(connectedClient)

    const implApi = createAPI(connectedClient)
    await withDeadline(
      implApi.handle(
        makeMessage({
          scene: "group",
          gid: "g888",
          gname: "集成测试群",
          text: "/复读 端到端链路正常",
          omitSummary: true,
        }),
      ),
      { signal: t.signal, label: "WebSocket /复读 handle" },
    )
    assert.deepEqual(await nextReply("WebSocket /复读 reply"), {
      scene: "group",
      id: "g888",
      data: "端到端链路正常",
    })

    await withDeadline(
      implApi.handle({
        id: "ws-rs-1",
        type: "message",
        scene: "group",
        time: 1755404533,
        user: { id: "u8", name: "WsUser" },
        group: { id: "g888", name: "集成测试群" },
        member: { id: "u8", name: "WsUser", card: "WsMemberCard" },
        message: [{ type: "text", data: "/你好" }],
      }),
      { signal: t.signal, label: "WebSocket /你好 handle" },
    )
    assert.deepEqual(await nextReply("WebSocket /你好 reply"), {
      scene: "group",
      id: "g888",
      data: "你好，WsMemberCard！欢迎在 集成测试群 交流。",
    })
  } finally {
    await stopApp()
    await stopImpl()
  }
})

async function runLiveSocketRpcScenario(t, clientSocketPath) {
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
  const stopSockImpl = trackProject(t, sockImpl)

  const origCwd = process.cwd()
  process.chdir(appDir)
  t.after(() => {
    try {
      process.chdir(origCwd)
    } catch {}
  })

  try {
    const sockApp = new Project({
      id: "template-sock",
      name: "template",
      command: { prefix: "/", split: " " },
      philia: {
        name: "TemplateApp",
        type: "Socket",
        role: "Client",
        path: [clientSocketPath],
      },
    })
    const stopSockApp = trackProject(t, sockApp)

    await withDeadline(sockImpl.start(), { signal: t.signal, label: "Socket sockImpl.start()" })
    try {
      await withDeadline(sockApp.start(), { signal: t.signal, label: "Socket sockApp.start()" })
      try {
        await waitForClientSubscription(sockApp, sockSubscribed, {
          signal: t.signal,
          label: `Socket subscription (${clientSocketPath})`,
        })
        assert.ok(sockClient)
        const sockApi = createAPI(sockClient)
        await withDeadline(
          sockApi.handle({
            id: "rs-sock-1",
            type: "message",
            scene: "group",
            time: 1755404533,
            user: { id: "u7", name: "User7" },
            group: { id: "g777", name: "Socket群" },
            member: { id: "u7", name: "User7", card: "SocketCard" },
            message: [{ type: "text", data: "/你好" }],
          }),
          { signal: t.signal, label: "Socket /你好 handle" },
        )
        assert.deepEqual(
          await withDeadline(gotSockReply, { signal: t.signal, label: "Socket /你好 reply" }),
          {
            scene: "group",
            id: "g777",
            data: "你好，SocketCard！欢迎在 Socket群 交流。",
          },
        )
      } finally {
        await stopSockApp()
      }
    } finally {
      await stopSockImpl()
    }
  } finally {
    process.chdir(origCwd)
  }
}

test("Project runs end-to-end over live Philia Socket RPC via file:// relative path (compatible with all host versions)", {
  timeout: E2E_TIMEOUT_MS,
}, async t => {
  await runLiveSocketRpcScenario(t, "file://../../Impl/NapCat/Philia")
})

test("Project runs end-to-end over bare relative Socket Client path (../../Impl/NapCat/Philia)", {
  timeout: E2E_TIMEOUT_MS,
}, async t => {
  if (!HOST_CAPABILITIES.resolveSocketClientPath) {
    const msg =
      "Host Philia lacks Philia.Project.resolveSocketClientPath (requires TRSSo/Philia#34); bare '../../Impl/NapCat/Philia' would resolve via legacy getProjectDir() instead of relative CWD. Covered live Socket RPC via 'file://../../Impl/NapCat/Philia'."
    if (process.env.PHILIA_STRICT_HOST_COMPAT === "1") {
      assert.fail(msg)
    }
    t.skip(msg)
    return
  }

  assert.equal(
    Philia.Project.resolveSocketClientPath("../../Impl/NapCat/Philia"),
    "../../Impl/NapCat/Philia",
  )
  await runLiveSocketRpcScenario(t, "../../Impl/NapCat/Philia")
})

test("Fail-fast RPC connection guard aborts unreachable client cleanly without hanging or leaking timers", {
  timeout: UNIT_TIMEOUT_MS,
}, async t => {
  const missingSock = path.join(os.tmpdir(), `philia-missing-${process.pid}-${Date.now()}.sock`)
  const { promise: neverSubscribed } = Promise.withResolvers()
  const app = new Project({
    id: "template-failfast",
    name: "TemplateFailFast",
    command: { prefix: "/", split: " " },
    philia: {
      name: "Philia",
      type: "Socket",
      role: "Client",
      path: [`file://${missingSock}`],
    },
  })
  const stopApp = trackProject(t, app)

  const startedAt = Date.now()
  try {
    await withDeadline(app.start(), { signal: t.signal, label: "Fail-fast app.start()" })
    await assert.rejects(
      () =>
        waitForClientSubscription(app, neverSubscribed, {
          signal: t.signal,
          timeoutMs: 1500,
          label: "Unreachable Socket check",
        }),
      err => {
        assert.match(err.message, /Unreachable Socket check failed fast/)
        assert.ok(err.message.includes(missingSock))
        return true
      },
    )
    assert.ok(Date.now() - startedAt < 1500)
  } finally {
    await stopApp()
  }
})

test("Project exposes Draft 2020-12 config schema and wizard helpers matching philia.yml", async () => {
  const { execFile } = await import("node:child_process")
  const { promisify } = await import("node:util")
  const execFileAsync = promisify(execFile)

  const schema = Project.getConfigSchema("Template")
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema")
  assert.equal(schema.type, "object")
  assert.equal(schema.title, "Template TypeScript 应用插件配置")
  assert.deepEqual(schema.required, ["id", "name", "command", "philia"])
  for (const key of ["id", "name", "plugin", "command", "philia", "logger"]) {
    assert.ok(schema.properties?.[key], `Missing schema property: ${key}`)
  }
  assert.equal(typeof Project.createConfig, "function")
  assert.equal(typeof Project.editConfig, "function")

  const repoRoot = path.resolve(import.meta.dirname, "..")
  const { stdout } = await execFileAsync(process.execPath, ["scripts/export-schema.mjs", "--check"], {
    cwd: repoRoot,
  })
  assert.match(stdout, /philia\.yml Draft 2020-12 schema check passed/)
})

test("Project plugin manager supports listSubPlugins and setSubPluginEnabled toggling", async () => {
  const project = new Project({
    id: "template-subplugins",
    name: "TemplateSubPlugins",
    command: { prefix: "/", split: " " },
    philia: {
      name: "Philia",
      type: "Socket",
      role: "Client",
      path: ["file:///tmp/philia-unused-subplugins.sock"],
    },
  })

  await project.plugin.load()
  try {
    const initial = project.plugin.listSubPlugins()
    assert.ok(initial.length >= 1, "Expected at least one loaded sub-plugin")
    const target = initial[0]
    assert.equal(target.enabled, true)

    const disabled = await project.plugin.setSubPluginEnabled({ id: target.id, enabled: false })
    const disabledEntry = disabled.find(p => p.id === target.id)
    assert.ok(disabledEntry)
    assert.equal(disabledEntry.enabled, false)

    const reenabled = await project.plugin.setSubPluginEnabled({ id: target.id, enabled: true })
    const reenabledEntry = reenabled.find(p => p.id === target.id)
    assert.ok(reenabledEntry)
    assert.equal(reenabledEntry.enabled, true)
  } finally {
    await project.plugin.execStop()
  }
})

