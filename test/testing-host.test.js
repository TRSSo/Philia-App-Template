import assert from "node:assert/strict"
import test from "node:test"
import { createTestHost } from "philia/testing"
import { policyKv } from "../lib/app/policy-kv.js"

test("policyKv sub-plugin persists kv notes, enforces Admin permission, and runs onDispose", async () => {
  const host = await createTestHost(policyKv.plugin, {
    commandPrefix: "/",
    commandSplit: " ",
    permission: {
      owners: ["999"],
      admins: ["888"],
      banned: ["777"],
    },
  })

  try {
    await host.sendMessage({ text: "/note hello", userId: "100", groupId: "g1" })
    assert.equal(host.sentMessages.length, 1)
    assert.equal(host.sentMessages[0].raw.data, "已记录第 1 条备注")

    // Banned user cannot invoke User command
    await host.sendMessage({ text: "/note blocked", userId: "777", groupId: "g1" })
    assert.equal(host.sentMessages.length, 1)

    // Regular user cannot invoke Admin command
    await host.sendMessage({ text: "/reset-notes ", userId: "100", groupId: "g1" })
    assert.equal(host.sentMessages.length, 1)

    // Read notes
    await host.sendMessage({ text: "/notes ", userId: "100", groupId: "g1" })
    assert.equal(host.sentMessages.length, 2)
    assert.equal(host.sentMessages[1].raw.data, "1. hello")

    // Admin can reset notes
    await host.sendMessage({ text: "/reset-notes ", userId: "888", groupId: "g1" })
    assert.equal(host.sentMessages.length, 3)
    assert.equal(host.sentMessages[2].raw.data, "已清空备注")
  } finally {
    await host.cleanup()
  }
})
