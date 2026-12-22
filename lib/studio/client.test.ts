import { afterEach, describe, expect, it, vi } from "vitest"

import {
  conversationTitleFromMessage,
  importStudioConversation,
  importStudioConversationsBulk,
  isRetryableStudioFailure,
  parseStudioStreamEvent,
  readStudioConversation,
  readStudioCampaigns,
  readStudioCampaignInputs,
  isKnownStudioPart,
  streamStudioMessage,
} from "./client"
import type { StudioConversation, StudioMessage, StudioStreamEvent } from "./types"

const encoder = new TextEncoder()

function sseResponse(frames: ReadonlyArray<StudioStreamEvent | string>): Response {
  const chunks = frames.map((frame) => encoder.encode(`data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`))
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  }), { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

function stubFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(String(input), init ?? {})))
  vi.stubGlobal("fetch", mock)
  return mock
}

const conversation: StudioConversation = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Review replies",
  status: "active",
  locationId: null,
  createdAt: "2026-11-08T09:00:00.000Z",
  updatedAt: "2026-11-08T10:00:00.000Z",
  lastMessageAt: "2026-11-08T10:00:00.000Z", accessRole: "owner", shared: false,
}

const message: StudioMessage = {
  id: "22222222-2222-4222-8222-222222222222",
  conversationId: conversation.id,
  seq: 2,
  role: "assistant",
  content: "Start with the unanswered reviews.",
  parts: [{ kind: "text", text: "Start with the unanswered reviews." }],
  intent: null,
  createdAt: "2026-11-08T10:00:01.000Z",
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe("campaign lookups", () => {
  it("loads only the requested member's current brief scope and rejects stale response identities", async () => {
    const expected = { workspaceId: "ws", conversationId: conversation.id, locationId: null, userId: "me", locale: "en" as const, locationSlug: "all" }
    const inputs = { locationSlug: "all", status: "no_offers", aiStatus: "ready", offers: [], offerCount: 0, otherScopes: false, voice: null }
    const signal = new AbortController().signal
    const fetcher = stubFetch(() => jsonResponse({ ...expected, inputs }))
    expect(await readStudioCampaignInputs(expected, signal)).toEqual({ ok: true, data: inputs })
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`/api/studio/conversations/${conversation.id}/campaign-inputs?workspaceId=ws&locale=en`,
      expect.objectContaining({ method: "GET", signal }))
    for (const invalid of [{ userId: "other" }, { workspaceId: "other" }, { conversationId: "other" },
      { locationId: "other" }, { inputs: { ...inputs, locationSlug: "other" } }]) {
      stubFetch(() => jsonResponse({ ...expected, inputs, ...invalid }))
      expect(await readStudioCampaignInputs(expected, signal)).toMatchObject({ ok: false })
    }
  })
  it("rejects a campaign offer that does not say whether it can be edited", async () => {
    const expected = { workspaceId: "ws", conversationId: conversation.id, locationId: null, userId: "me", locale: "en" as const, locationSlug: "all" }
    const offer = {
      id: "cccccccc-1111-4111-8111-111111111111", title: "Lunch", details: "Rice and tea", terms: "Dine in",
      price: "HK$88", revision: 2, validFrom: "2026-12-01", validUntil: "2026-12-20",
    }
    const inputs = { locationSlug: "all", status: "ready", aiStatus: "ready", offers: [offer], offerCount: 1, otherScopes: false, voice: "warm" }
    stubFetch(() => jsonResponse({ ...expected, inputs }))
    expect(await readStudioCampaignInputs(expected)).toEqual({ ok: false, status: 200, code: "unavailable", error: "invalid_response" })
  })
  const requestId = "44444444-4444-4444-8444-444444444444"
  const part = { kind: "campaign", requestId, actionId: "aaaaaaaa-1111-4111-8111-111111111111", runId: "aaaa1111-2222-4222-8222-222222222222" }
  it("recognizes the persisted marker and rejects malformed ids", () => {
    expect(isKnownStudioPart(part)).toBe(true)
    expect(isKnownStudioPart({ ...part, runId: null })).toBe(false)
    expect(isKnownStudioPart({ ...part, requestId: "invalid" })).toBe(false)
  })
  it("rejects malformed retry metadata and foreign brief context", async () => {
    const row = { ...part, status: "failed", channel: "google", usagePending: false }
    for (const invalid of [{ retryable: "yes" }, { inputHint: "private" }, { command: {
      requestId, channel: "google", conversationId: "other", expectedOfferRevision: 1, offerId: part.runId, brief: { goal: "hidden" },
    } }]) {
      stubFetch(() => jsonResponse({ campaigns: [{ ...row, ...invalid }] }))
      expect(await readStudioCampaigns("workspace", conversation.id, [requestId])).toMatchObject({ ok: false, error: "invalid_response" })
    }
  })
  it("accepts known draft failures but rejects unrecognised service messages", async () => {
    const row = { ...part, status: "failed", channel: "google", usagePending: false, retryable: true }
    for (const inputHint of ["no_model_output", "campaign_too_long", "private provider message"]) {
      stubFetch(() => jsonResponse({ campaigns: [{ ...row, inputHint }] }))
      expect((await readStudioCampaigns("workspace", conversation.id, [requestId])).ok).toBe(inputHint !== "private provider message")
    }
  })

  it("accepts known field hints without accepting arbitrary provider text", async () => {
    const row = { ...part, status: "needs_input", channel: "google", usagePending: false, inputHint: "booking_method" }
    stubFetch(() => jsonResponse({ campaigns: [row] }))
    expect((await readStudioCampaigns("workspace", conversation.id, [requestId])).ok).toBe(true)
  })
  it("rejects incomplete posting targets before a versionless report can be offered", async () => {
    const version = { versionId: part.runId, versionNo: 2, body: "Draft", approval: "draft", warnings: [] }
    const row = { ...part, status: "ready", channel: "google", version, newerWork: false }
    const target = { versionId: part.actionId, versionNo: 1, locationName: "Central" }
    const posting = { ...target, id: "23", mode: "export", status: "pending", reportedByMe: false, canReport: true }
    for (const extra of [{ posting }, { manualPosting: target }]) {
      stubFetch(() => jsonResponse({ campaigns: [{ ...row, ...extra }] }))
      expect((await readStudioCampaigns("workspace", conversation.id, [requestId])).ok).toBe(true)
    }
    for (const extra of [{ earlierReports: [posting] }, { earlierReports: [{ ...posting, status: "posted", versionId: null }] },
      { posting: { ...posting, versionId: undefined } }, { posting: { ...posting, id: "" } },
      { posting: { ...posting, reportedByMe: "false" } }, { manualPosting: { ...target, versionNo: 0 } }]) {
      stubFetch(() => jsonResponse({ campaigns: [{ ...row, ...extra }] }))
      expect(await readStudioCampaigns("workspace", conversation.id, [requestId])).toMatchObject({ ok: false, error: "invalid_response" })
    }
  })
  it("loads a deduplicated page with GET and rejects responses for unrelated requests", async () => {
    const states = [{ requestId, status: "unavailable" }]
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ campaigns: states }))
      .mockResolvedValueOnce(Response.json({ campaigns: [{ requestId: "foreign", status: "unavailable" }] }))
    vi.stubGlobal("fetch", fetcher)
    const signal = new AbortController().signal
    expect(await readStudioCampaigns("workspace", conversation.id, [requestId, requestId], signal)).toEqual({ ok: true, data: states })
    expect(fetcher).toHaveBeenCalledWith(`/api/studio/conversations/${conversation.id}/campaigns?workspaceId=workspace&requestId=${requestId}`, expect.objectContaining({ method: "GET", signal }))
    expect(await readStudioCampaigns("workspace", conversation.id, [requestId])).toMatchObject({ ok: false, code: "unavailable" })
  })
})

describe("parseStudioStreamEvent", () => {
  it("accepts every event the wire contract allows", () => {
    expect(parseStudioStreamEvent(JSON.stringify({ type: "status", stage: "drafting" }))).toEqual({ type: "status", stage: "drafting" })
    expect(parseStudioStreamEvent(JSON.stringify({ type: "user", message }))).toEqual({ type: "user", message })
    expect(parseStudioStreamEvent(JSON.stringify({ type: "delta", text: "Hm" }))).toEqual({ type: "delta", text: "Hm" })
    expect(parseStudioStreamEvent(JSON.stringify({ type: "message", message, conversation }))).toEqual({ type: "message", message, conversation })
    expect(parseStudioStreamEvent(JSON.stringify({ type: "error", code: "rate_limited", message: "slow down", retryable: true }))).toMatchObject({ code: "rate_limited", retryable: true })
    expect(parseStudioStreamEvent(JSON.stringify({ type: "done" }))).toEqual({ type: "done" })
  })

  it("preserves document and search-brief citations in streamed and reloaded messages", async () => {
    const attached: StudioMessage = { ...message, role: "user", parts: [
      { kind: "text", text: "Use these sources." },
      { kind: "citation", refs: [
        { source: "document", documentVersionId: "doc-version", title: "owner-hours.txt", truncated: false },
        { source: "search_brief", searchBriefId: "brief", title: "Approved research brief", truncated: true },
      ] },
    ] };
    expect(parseStudioStreamEvent(JSON.stringify({ type: "user", message: attached }))).toEqual({ type: "user", message: attached });
    stubFetch(() => jsonResponse({ conversation, messages: [attached], hasMore: false }));
    const result = await readStudioConversation("workspace", conversation.id);
    expect(result).toMatchObject({ ok: true, data: { messages: [attached] } });
  });

  it("drops malformed frames instead of trusting them", () => {
    expect(parseStudioStreamEvent("{not json")).toBeNull()
    expect(parseStudioStreamEvent(JSON.stringify({ type: "status", stage: "napping" }))).toBeNull()
    expect(parseStudioStreamEvent(JSON.stringify({ type: "delta", text: 42 }))).toBeNull()
    expect(parseStudioStreamEvent(JSON.stringify({ type: "message", message: { id: "x" }, conversation }))).toBeNull()
    expect(parseStudioStreamEvent(JSON.stringify({ type: "unknown" }))).toBeNull()
  })

  it.each([
    { kind: "citation" },
    { kind: "citation", refs: [null] },
    { kind: "citation", refs: [{ source: "document", title: "Hours", truncated: false }] },
    { kind: "citation", refs: [{ source: "unknown", documentVersionId: "id", title: "Hours", truncated: false }] },
  ])("rejects malformed citation frames without exposing them to the renderer: %j", part => {
    expect(parseStudioStreamEvent(JSON.stringify({ type: "user", message: { ...message, parts: [part] } }))).toBeNull();
  });

  it("maps an unknown server error code to the generic unavailable code", () => {
    expect(parseStudioStreamEvent(JSON.stringify({ type: "error", code: "something_new", message: "x", retryable: false }))).toMatchObject({ code: "unavailable" })
  })
})

describe("streamStudioMessage", () => {
  it("posts the workspace turn and dispatches typed events in order", async () => {
    const seen: StudioStreamEvent[] = []
    const mock = stubFetch(() => sseResponse([
      { type: "status", stage: "reading" },
      { type: "user", message: { ...message, id: "user-1", seq: 1, role: "user", content: "Why first?" } },
      { type: "delta", text: "Start " },
      { type: "message", message, conversation },
      { type: "done" },
    ]))
    const result = await streamStudioMessage("ws-1", conversation.id, { text: "Why first?", locationId: "loc-1" }, { locale: "zh-HK", onEvent: (event) => seen.push(event) })
    expect(result).toEqual({ ok: true })
    expect(seen.map((event) => event.type)).toEqual(["status", "user", "delta", "message", "done"])
    const call = mock.mock.calls[0]!
    expect(String(call[0])).toContain(`/api/studio/conversations/${conversation.id}/messages?locale=zh-HK`)
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ workspaceId: "ws-1", text: "Why first?", locationId: "loc-1" })
  })

  it("skips a malformed data frame but keeps reading", async () => {
    stubFetch(() => sseResponse(["this is not json", { type: "done" } as StudioStreamEvent]))
    const seen: StudioStreamEvent[] = []
    const result = await streamStudioMessage("ws-1", conversation.id, { text: "Hi" }, { onEvent: (event) => seen.push(event) })
    expect(result).toEqual({ ok: true })
    expect(seen).toEqual([{ type: "done" }])
  })

  it("returns a pre-stream JSON error as a typed failure", async () => {
    stubFetch(() => jsonResponse({ error: "ai_paused" }, 503))
    const result = await streamStudioMessage("ws-1", conversation.id, { text: "Hi" })
    expect(result).toEqual({ ok: false, status: 503, code: "ai_paused", error: "ai_paused" })
  })

  it("returns a mid-stream error event as a failure", async () => {
    stubFetch(() => sseResponse([
      { type: "user", message: { ...message, id: "user-1", seq: 1, role: "user", content: "Hi" } },
      { type: "error", code: "unavailable", message: "boom", retryable: true },
      { type: "done" },
    ]))
    const result = await streamStudioMessage("ws-1", conversation.id, { text: "Hi" })
    expect(result).toMatchObject({ ok: false, code: "unavailable" })
  })

  it("reports a stream that ends before done", async () => {
    stubFetch(() => sseResponse([{ type: "delta", text: "half" }]))
    const result = await streamStudioMessage("ws-1", conversation.id, { text: "Hi" })
    expect(result).toEqual({ ok: false, status: 200, code: "stream", error: "stream_ended" })
  })

  it("resolves an aborted request instead of throwing", async () => {
    stubFetch(() => Promise.reject(new DOMException("Aborted", "AbortError")))
    const controller = new AbortController()
    controller.abort()
    const result = await streamStudioMessage("ws-1", conversation.id, { text: "Hi" }, { signal: controller.signal })
    expect(result).toEqual({ ok: false, status: 0, code: "aborted", error: "aborted" })
  })

  it("resolves a network failure instead of throwing", async () => {
    stubFetch(() => Promise.reject(new TypeError("Failed to fetch")))
    const result = await streamStudioMessage("ws-1", conversation.id, { text: "Hi" })
    expect(result).toEqual({ ok: false, status: 0, code: "network", error: "network" })
  })
})

describe("readStudioConversation", () => {
  it("sorts messages by seq and reports invalid responses as a typed failure", async () => {
    stubFetch(() => jsonResponse({ conversation, messages: [{ ...message, seq: 4 }, { ...message, id: "b", seq: 3 }], hasMore: true }))
    const result = await readStudioConversation("ws-1", conversation.id)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.data.messages.map((entry) => entry.seq)).toEqual([3, 4])
      expect(result.data.hasMore).toBe(true)
    }
    stubFetch(() => jsonResponse({ nope: true }))
    expect(await readStudioConversation("ws-1", conversation.id)).toMatchObject({ ok: false, code: "unavailable" })
  })
})

describe("conversationTitleFromMessage", () => {
  it("uses the first non-empty line and truncates to the stored limit", () => {
    expect(conversationTitleFromMessage("\n\n  What changed?  \nmore")).toBe("What changed?")
    const long = conversationTitleFromMessage("x".repeat(100))
    expect(Array.from(long).length).toBe(80)
    expect(long.endsWith("…")).toBe(true)
    expect(conversationTitleFromMessage("   ")).toBe("")
  })
})

describe("isRetryableStudioFailure", () => {
  it("treats transport and provider-transient codes as retryable", () => {
    expect(isRetryableStudioFailure("network")).toBe(true)
    expect(isRetryableStudioFailure("conversation_busy")).toBe(true)
    expect(isRetryableStudioFailure("ai_unavailable")).toBe(true)
    expect(isRetryableStudioFailure("forbidden")).toBe(false)
    expect(isRetryableStudioFailure("not_found")).toBe(false)
  })
})

describe("local-thread import bridge", () => {
  const versionIds = Array.from({ length: 20 }, (_, index) => `11111111-1111-4111-8111-${String(index + 1).padStart(12, "0")}`)

  it("forwards a full-size local title and all 20 cited documents", async () => {
    const fetchMock = stubFetch(() => jsonResponse({ conversation }, 201))
    const title = "茶".repeat(140)

    const result = await importStudioConversation("workspace", {
      title,
      notes: Array.from({ length: 40 }, (_, index) => `note ${index + 1}`),
      documentVersionIds: versionIds,
    })

    expect(result).toEqual({ ok: true, data: conversation })
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(String((fetchMock.mock.calls[0][0]))).toBe("/api/studio/conversations/import")
    expect(body.title).toBe(title)
    expect(body.notes).toHaveLength(40)
    expect(body.documentVersionIds).toEqual(versionIds)
  })

  it("forwards all 20 cited documents for every thread in a bulk import", async () => {
    const second: StudioConversation = { ...conversation, id: "33333333-3333-4333-8333-333333333333", title: "Second" }
    const fetchMock = stubFetch(() => jsonResponse({ conversations: [conversation, second], messageCount: 3 }, 201))

    const result = await importStudioConversationsBulk("workspace", {
      threads: [
        { title: "First", notes: ["one", "two"], documentVersionIds: versionIds },
        { title: "Second", notes: ["three"], documentVersionIds: versionIds },
      ],
    })

    expect(result.ok).toBe(true)
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.threads.map((thread: { documentVersionIds: string[] }) => thread.documentVersionIds)).toEqual([versionIds, versionIds])
    expect(body.threads.map((thread: { title: string }) => thread.title)).toEqual(["First", "Second"])
  })
})
