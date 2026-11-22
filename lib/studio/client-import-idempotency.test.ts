import { describe, expect, it, vi } from "vitest"

import { importStudioConversation, importStudioConversationsBulk } from "./client"
import type { StudioConversation } from "./types"

const conversation: StudioConversation = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Local idea",
  status: "active",
  locationId: null,
  createdAt: "2026-11-09T00:00:00.000Z",
  updatedAt: "2026-11-09T00:00:00.000Z",
  lastMessageAt: "2026-11-09T00:00:00.000Z",
  accessRole: "owner",
  shared: false,
}

function respond(body: unknown, status = 201) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

describe("local thread id forwarding", () => {
  it("sends the exact local thread id so the server can derive an idempotency key", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => respond({ conversation }))
    vi.stubGlobal("fetch", fetchMock)
    try {
      const result = await importStudioConversation("workspace", {
        title: "Local idea",
        notes: ["note"],
        localThreadId: " local-thread-1 ",
      })
      expect(result).toEqual({ ok: true, data: conversation })
      const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
      expect(body.localThreadId).toBe(" local-thread-1 ")
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("omits the id for clients without one and forwards every bulk thread id in order", async () => {
    const second: StudioConversation = { ...conversation, id: "22222222-2222-4222-8222-222222222222", title: "Second" }
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => respond({ conversations: [conversation, second], messageCount: 2 }))
    vi.stubGlobal("fetch", fetchMock)
    try {
      await importStudioConversation("workspace", { title: "Old client", notes: ["note"] })
      await importStudioConversationsBulk("workspace", {
        threads: [
          { title: "First", notes: ["one"], localThreadId: "local-a" },
          { title: "Second", notes: ["two"] },
        ],
      })
      const single = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
      const bulk = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
      expect(single.localThreadId).toBeUndefined()
      expect(bulk.threads.map((thread: { localThreadId?: string }) => thread.localThreadId)).toEqual(["local-a", undefined])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
