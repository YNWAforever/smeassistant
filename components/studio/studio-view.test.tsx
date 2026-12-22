// @vitest-environment jsdom
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime"
import type { NextRouter } from "next/router"
import Link from "next/link"
import { StrictMode } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const push = vi.hoisted(() => vi.fn())
vi.mock("next/navigation", () => ({
  usePathname: () => "/en/owner/kam-man-house/studio",
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push, replace: (href: string) => window.history.replaceState(null, "", href), refresh: vi.fn() }),
}))

import { StudioView, type StudioViewProps } from "@/components/studio/studio-view"
import { StudioDraftProvider } from "@/components/studio/draft-session"
import { ConversationNavigationProvider } from "@/components/workspace/conversation-navigation"
import { WorkspacePageFrame } from "@/components/workspace-shell"
import { RescanButton } from "@/components/workspace/rescan-button"
import { copy } from "@/lib/copy"
import type { StudioCampaignInputs } from "@/lib/studio/campaign"
import { resolveStudioStarters } from "@/lib/studio/chips"
import { studioText } from "@/lib/studio/copy"
import { STUDIO_MESSAGE_MAX } from "@/lib/studio/types"
import { writeConversationThreads } from "@/lib/workspace/conversation-store"
import type {
  CampaignCommand,
  StudioContextSummary,
  StudioConversation,
  StudioMessage,
  StudioPromptChip,
  StudioStreamEvent,
} from "@/lib/studio/types"

const t = studioText("en")
const WORKSPACE_ID = "ws-1"
const WORKSPACE_SLUG = "kam-man-house"
const ACTION_ID = "11111111-2222-4333-8444-555555555555"
const VERSION_ID = "66666666-7777-4888-8999-aaaaaaaaaaaa"

const encoder = new TextEncoder()

const conversationA: StudioConversation = {
  id: "aaaaaaaa-1111-4111-8111-111111111111",
  title: "What should I do first?",
  status: "active",
  locationId: null,
  createdAt: "2026-11-08T09:00:00.000Z",
  updatedAt: "2026-11-08T10:00:00.000Z",
  lastMessageAt: "2026-11-08T10:00:00.000Z", accessRole: "owner", shared: false,
}

const conversationB: StudioConversation = {
  id: "bbbbbbbb-2222-4222-8222-222222222222",
  title: "What changed since the last scan?",
  status: "active",
  locationId: null,
  createdAt: "2026-11-07T09:00:00.000Z",
  updatedAt: "2026-11-07T10:00:00.000Z",
  lastMessageAt: "2026-11-07T10:00:00.000Z", accessRole: "owner", shared: false,
}

function userMessage(seq: number, content: string, conversation = conversationA): StudioMessage {
  return {
    id: `user-${seq}`,
    conversationId: conversation.id,
    seq,
    role: "user",
    content,
    parts: [{ kind: "text", text: content }],
    intent: null,
    createdAt: "2026-11-08T10:00:00.000Z",
  }
}

function assistantMessage(seq: number, messageText: string, extraParts: StudioMessage["parts"] = [], conversation = conversationA): StudioMessage {
  return {
    id: `assistant-${seq}`,
    conversationId: conversation.id,
    seq,
    role: "assistant",
    content: messageText,
    parts: [{ kind: "text", text: messageText }, ...extraParts],
    intent: null,
    createdAt: "2026-11-08T10:00:01.000Z",
  }
}

const evidencePart: StudioMessage["parts"][number] = {
  kind: "evidence",
  refs: [
    {
      evidenceId: "ev:1",
      scanId: "scan-1",
      factType: "Observed",
      label: "Unanswered reviews",
      value: "1 review unanswered",
      observedAt: "2026-10-17T00:00:00.000Z",
      source: "Google Business Profile",
    },
  ],
}

const artifactPart: StudioMessage["parts"][number] = {
  kind: "artifact",
  actionId: ACTION_ID,
  actionTitle: "Reply to the waiting review",
  artifactType: "review_reply",
  title: "Review reply draft",
  body: "Thank you for your review. We appreciate your feedback.",
  acceptanceCriteria: ["Uses the confirmed brand voice"],
  draftRunId: "run-1",
  requiresApproval: true,
}

function contextSummary(overrides: Partial<StudioContextSummary> = {}): StudioContextSummary {
  return {
    locationName: "Yik Yam",
    latestScan: { score: "78", coverage: "86%", observedAt: "2026-11-01T00:00:00.000Z", observedLabel: "1 Nov 2026" },
    openActions: [{ id: ACTION_ID, title: "Reply to the waiting review", priority: "High", state: "Open" }],
    waitingVersions: 1,
    google: "Connected",
    pendingInputs: 0,
    brandFactCount: 3,
    ...overrides,
  }
}

const chips: StudioPromptChip[] = [
  { id: "starter_priorities", label: "What should I do first?", message: "What should I do first, and why?" },
  { id: "starter_changed", label: "What changed?", message: "What changed since the last comparable scan?" },
]


function baseProps(overrides: Partial<StudioViewProps> = {}): StudioViewProps {
  return {
    locale: "en",
    workspaceId: WORKSPACE_ID,
    workspaceName: "Kam Man House",
    workspaceSlug: WORKSPACE_SLUG,
    userId: "user-1",
    role: "owner",
    locationSlug: "all",
    locations: [{ id: "loc-1", slug: "yik-yam", name: "Yik Yam" }],
    conversations: [],
    activeConversationId: null,
    initialMessages: [],
    initialHasMore: false,
    contextSummary: contextSummary(),
    chips,
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

function sseResponse(frames: ReadonlyArray<StudioStreamEvent | string>): Response {
  const chunks = frames.map((frame) => encoder.encode(`data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`))
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  }), { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } })
}

/** A stream the test drives frame by frame; aborting the request errors it, like a real socket. */
function controlledSse() {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  const stream = new ReadableStream<Uint8Array>({
    start(next) {
      controller = next
    },
  })
  return {
    response: new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } }),
    push(frame: StudioStreamEvent | string) {
      controller?.enqueue(encoder.encode(`data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`))
    },
    failAbort() {
      controller?.error(new DOMException("Aborted", "AbortError"))
    },
  }
}

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>

let fetchMock: ReturnType<typeof vi.fn>

function installFetch(handler: Handler) {
  fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(String(input), init ?? {})))
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

function messagesPostCall() {
  const call = fetchMock.mock.calls.find(([url, init]) => String(url).includes("/messages") && (init as RequestInit | undefined)?.method === "POST")
  expect(call).toBeDefined()
  return {
    url: String(call![0]),
    body: JSON.parse(String((call![1] as RequestInit).body)) as Record<string, unknown>,
    init: call![1] as RequestInit,
  }
}

function composer() {
  return screen.getByLabelText(t.composer.label) as HTMLTextAreaElement
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    media, matches: false, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  window.history.replaceState(null, "", "/")
})

describe("Studio promotion entry", () => {
  const campaignInputs: StudioCampaignInputs = {
    status: "ready", aiStatus: "ready", locationSlug: "all", voice: "warm", otherScopes: true, offerCount: 1,
    offers: [{ id: "cccccccc-1111-4111-8111-111111111111", title: "Lunch", price: "HK$88", details: "Rice and tea", terms: "Dine in",
      revision: 2, validFrom: "2026-12-01", validUntil: "2026-12-20", canEdit: true }],
  }

  it.each([
    ["en", "Promotion brief", "Prepare draft"],
    ["zh-HK", "推廣簡報", "準備草稿"],
    ["zh-TW", "推廣簡報", "準備草稿"],
  ] as const)("opening a brief has no side effects in %s", (locale, heading, prepare) => {
    installFetch(() => jsonResponse({}, 500))
    render(<StrictMode><StudioView {...baseProps({ locale, campaignInputs })} /></StrictMode>)
    const log = within(screen.getByRole("log"))
    expect(log.getByRole("heading", { name: heading })).toBeInTheDocument()
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(log.getByText("HK$88")).toBeInTheDocument()
    expect(log.getByText("Dine in")).toBeInTheDocument()
    expect(screen.getByLabelText(studioText(locale).composer.label)).not.toHaveFocus()
    const goal = log.getAllByRole("textbox")[0]
    fireEvent.change(goal, { target: { value: "Lunch crowds" } })
    fireEvent.click(log.getByRole("radio", { name: /Instagram/ }))
    expect(log.getByRole("button", { name: prepare })).toBeEnabled()
    expect(window.location.href).not.toContain("Lunch")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  const requestId = "dddddddd-1111-4111-8111-111111111111"
  const runId = "eeeeeeee-1111-4111-8111-111111111111"
  const editId = "ffffffff-1111-4111-8111-111111111111"
  const command: CampaignCommand = {
    conversationId: conversationA.id, requestId, channel: "google", offerId: campaignInputs.offers[0].id,
    expectedOfferRevision: 2, baseVersionId: null, voice: "warm", brief: { goal: "Lunch crowds" },
  }
  function marker(campaign = command, seq = 1): StudioMessage {
    return { ...userMessage(seq, "Prepare a Google promotion"), parts: [
      { kind: "campaign", requestId: campaign.requestId, actionId: ACTION_ID, runId },
    ] }
  }
  const resumed = baseProps({ campaignInputs, campaignResume: command, initialMessages: [marker()],
    activeConversationId: conversationA.id, conversations: [conversationA, conversationB] })
  const version = { versionId: VERSION_ID, versionNo: 1, approval: "draft", body: "Lunch is ready", warnings: [] }
  const latestEdit = { ...version, versionId: editId, versionNo: 2, approval: "approved", body: "Lunchtime together" }
  const ready = { requestId, runId, actionId: ACTION_ID, command, channel: "google", status: "ready", version, newerWork: false }
  const created = { actions: [{ actionId: ACTION_ID, channel: "google", created: true }] }
  const detail = (messages: StudioMessage[], hasMore = false) => jsonResponse({ conversation: conversationA, messages, hasMore })
  const bodyOf = (init: RequestInit) => JSON.parse(String(init.body))
  const button = (name: string) => screen.getByRole("button", { name })
  const inputsReply = (inputs = campaignInputs) => jsonResponse({
    workspaceId: WORKSPACE_ID, conversationId: conversationA.id, userId: "user-1", locationId: null, inputs,
  })
  const selectChat = (chat: StudioConversation) => fireEvent.click(
    within(screen.getByRole("navigation", { name: t.rail.listLabel })).getByRole("button", { name: chat.title }),
  )

  it("returns to the unsent chat draft when a fresh mobile brief is cancelled", () => {
    vi.stubGlobal("innerWidth", 390)
    installFetch(() => jsonResponse({}, 500))
    const view = render(<StudioView {...baseProps()} />)
    fireEvent.change(composer(), { target: { value: "Unsent question" } })
    window.history.replaceState(null, "", "/conversation?new=1&ask=promote_offer")
    view.rerender(<StudioView {...baseProps({ campaignInputs })} />)

    expect(screen.getByRole("heading", { name: "Promotion brief" })).toHaveFocus()
    expect(screen.queryByRole("textbox", { name: t.composer.label })).toBeNull()
    expect(screen.queryByRole("button", { name: t.evidence.title })).toBeNull()
    fireEvent.change(screen.getByLabelText(/What should this promotion achieve/), { target: { value: "Lunch crowds" } })
    fireEvent.click(button("Cancel"))

    expect(screen.queryByRole("heading", { name: "Promotion brief" })).toBeNull()
    expect(window.location.search).not.toContain("ask=promote_offer")
    expect(composer()).toHaveValue("Unsent question")
    expect(composer()).toHaveFocus()
    expect(button(t.composer.send)).toBeEnabled()
    expect(button(t.evidence.title)).toBeVisible()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("opens the mobile composer with the planning question when no offers are available", () => {
    vi.stubGlobal("innerWidth", 390)
    installFetch(() => jsonResponse({}, 500))
    render(<StudioView {...baseProps({ campaignInputs: { ...campaignInputs, offers: [], offerCount: 0, status: "no_offers" } })} />)
    fireEvent.click(button("Plan in chat"))
    expect(screen.queryByRole("heading", { name: "Promotion brief" })).toBeNull()
    expect(composer().value).toContain("Help me plan a promotion")
    expect(composer()).toHaveFocus()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("keeps mobile chat and refinement accessible after editing a saved brief", async () => {
    vi.stubGlobal("innerWidth", 390)
    installFetch(() => jsonResponse({ campaigns: [ready] }))
    render(<StudioView {...resumed} />)
    await screen.findByText(version.body)
    fireEvent.change(composer(), { target: { value: "Unsent question" } })
    fireEvent.click(button("Edit brief"))
    expect(screen.getByRole("heading", { name: "Promotion brief" })).toHaveFocus()
    expect(screen.queryByRole("textbox", { name: t.composer.label })).toBeNull()
    fireEvent.click(button("Cancel"))
    expect(composer()).toHaveFocus()
    expect(composer()).toHaveValue("Unsent question")

    fireEvent.click(button("Edit brief"))
    fireEvent.click(button("Refine in chat"))
    expect(composer()).toHaveFocus()
    expect(composer()).toHaveValue("")
    fireEvent.change(composer(), { target: { value: "Shorter please" } })
    fireEvent.click(button("Cancel"))
    expect(composer()).toHaveFocus()
    expect(composer()).toHaveValue("Unsent question")
  })

  function fillBrief() {
    render(<StudioView {...baseProps({ campaignInputs })} />)
    fireEvent.change(screen.getByLabelText(/What should this promotion achieve/), { target: { value: " Lunch crowds " } })
    fireEvent.click(screen.getByRole("radio", { name: /Google Business/ }))
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(button("Prepare draft"))
  }

  it("one Prepare click calls one selected channel", async () => {
    let submitted!: CampaignCommand
    installFetch((url, init) => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA }, 201)
      if (url.endsWith("/promotions")) return jsonResponse(created, 201)
      if (url.endsWith("/run")) {
        submitted = bodyOf(init).campaign
        return jsonResponse({ runId, state: "succeeded", versionId: VERSION_ID })
      }
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: [{ ...ready, requestId: submitted.requestId, command: submitted }] })
      return detail([marker(submitted)])
    })
    fillBrief()
    expect(composer()).toBeDisabled()
    expect(await screen.findByText(version.body)).toBeInTheDocument()
    expect(submitted).toEqual({ ...command, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    const writes = fetchMock.mock.calls.filter(([, init]) => init.method === "POST")
    expect(writes.map(([url]) => url)).toEqual(["/api/studio/conversations", `/api/offers/${command.offerId}/promotions`, `/api/actions/${ACTION_ID}/run`])
    expect(bodyOf(writes[1][1])).toEqual({ channels: ["google"], conversationId: conversationA.id, expectedOfferRevision: 2 })
    for (const [, init] of writes) expect(new Headers(init.headers).get("x-sme-expected-actor")).toBe("user-1")
    expect(bodyOf(writes[2][1])).toEqual({ campaign: submitted })
    expect(screen.queryByLabelText(/What should this promotion achieve/)).toBeNull()
    expect(window.location.search).toContain("chat=" + conversationA.id)
    expect(window.location.search).not.toContain("Lunch")
    fireEvent.click(button("Edit brief"))
    expect(screen.getByLabelText(/What should this promotion achieve/)).toHaveValue("Lunch crowds")
    expect(screen.getByRole("radio", { name: /Google Business/ })).toBeDisabled()
  })

  it("resume never submits and links the approved edit to review with the real scope", async () => {
    installFetch(() => jsonResponse({ campaigns: [{ ...ready, latestEdit }] }))
    window.history.replaceState(null, "", "/conversation?location=all&chat=" + conversationA.id + "#studio-campaign-" + requestId)
    render(<StrictMode><StudioView {...resumed} /></StrictMode>)
    expect(await screen.findByText(latestEdit.body)).toBeInTheDocument()
    const href = `/en/owner/${WORKSPACE_SLUG}/conversation?location=all&chat=${conversationA.id}&review=${requestId}&version=${editId}`
    expect(screen.getByRole("link", { name: "Review version 2" })).toHaveAttribute("href", href)
    expect(screen.getByRole("link", { name: "Edit text" })).toHaveAttribute("href", href)
    await waitFor(() => expect(document.getElementById("studio-campaign-" + requestId)).toHaveFocus())
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })

  it("refreshes the delivered version after a teammate answers, without re-running or moving the review target", async () => {
    let answered = false
    installFetch((url, init) => {
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: [{ ...ready, latestEdit, posting: {
        id: "41", versionId: editId, versionNo: 2, locationName: null, mode: "copy", canReport: true,
        status: answered ? "posted" : "pending", reportedByMe: false,
      } }] })
      if (url === `/api/actions/${ACTION_ID}/applied` && init.method === "POST") {
        answered = true
        return jsonResponse({ applicationId: "record", alreadyRecorded: true })
      }
      throw new Error("Unexpected request " + url)
    })
    window.history.replaceState(null, "", "/conversation?location=all&chat=" + conversationA.id + "#studio-campaign-" + requestId)
    render(<StudioView {...resumed} />)
    expect(await screen.findByRole("heading", { name: "Did you post this version?" })).toBeVisible()
    expect(document.getElementById("studio-campaign-" + requestId)).toHaveFocus()
    fireEvent.click(button("I posted it"))
    expect(await screen.findByText("Posted · reported by your team")).toBeVisible()
    expect(screen.queryByText("Posted · reported by you")).toBeNull()
    expect(screen.queryByText("Did you post this version?")).toBeNull()
    const writes = fetchMock.mock.calls.filter(([, init]) => init.method === "POST")
    expect(writes).toHaveLength(1)
    expect(bodyOf(writes[0][1])).toEqual({ output_version_id: editId })
  })

  it("a normal question leaves the draft alone", async () => {
    installFetch(url => url.includes("/campaigns?") ? jsonResponse({ campaigns: [ready] }) :
      sseResponse([{ type: "user", message: userMessage(2, "When?") },
        { type: "message", conversation: conversationA, message: assistantMessage(3, "At noon.") }, { type: "done" }]))
    render(<StudioView {...resumed} />)
    await screen.findByText(version.body)
    fireEvent.change(composer(), { target: { value: "When?" } })
    fireEvent.click(button("Refine in chat"))
    expect(composer()).toHaveValue("")
    fireEvent.click(button("Cancel"))
    expect(composer()).toHaveValue("When?")
    fireEvent.click(button(t.composer.send))
    await screen.findByText("At noon.")
    expect(screen.getByText(version.body)).toBeInTheDocument()
    expect(messagesPostCall().body).toMatchObject({ text: "When?" })
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1)
  })

  it.each([undefined, 120])("refine targets the selected saved edit with prior ceiling %s", async limit => {
    const runs: CampaignCommand[] = []
    installFetch((url, init) => {
      if (url.endsWith("/run")) {
        runs.push(bodyOf(init).campaign)
        return jsonResponse({ runId, state: "running" })
      }
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: new URL(url, window.location.origin).searchParams.getAll("requestId")
        .map(id => id === requestId ? { ...ready, latestEdit, command: limit ? { ...command, baseVersionId: VERSION_ID, refinement: "最多120字" } : command } :
          { ...ready, command: runs[0], requestId: id, status: "pending", usagePending: false }) })
      return detail([marker(), marker(runs[0], 2)])
    })
    render(<StudioView {...resumed} />)
    await screen.findByText(latestEdit.body)
    fireEvent.change(composer(), { target: { value: "Unsent question" } })
    fireEvent.click(button("Refine in chat"))
    expect(screen.getByText("Refine version 2")).toBeInTheDocument()
    expect(composer()).toHaveFocus()
    fireEvent.change(composer(), { target: { value: "x".repeat(241) } })
    expect(button(t.composer.send)).toBeDisabled()
    fireEvent.change(composer(), { target: { value: "  Shorter please  " } })
    fireEvent.click(button(t.composer.send))
    await screen.findByRole("button", { name: "Check status" })
    expect(runs).toEqual([{ ...command, requestId: expect.not.stringMatching(requestId), baseVersionId: editId, refinement: "Shorter please", ...(limit && { inheritedLimit: limit }) }])
    expect(composer()).toHaveValue("Unsent question")
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST").map(([url]) => url)).toEqual([`/api/actions/${ACTION_ID}/run`])
  })

  it("retries a lost pre-queue command only after explicit reconciliation with the same actor, action and request", async () => {
    const runs: CampaignCommand[] = []
    installFetch((url, init) => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA }, 201)
      if (url.endsWith("/promotions")) return jsonResponse(created, 201)
      if (url.endsWith("/run")) {
        runs.push(bodyOf(init).campaign)
        if (runs.length === 1) return Promise.reject(new TypeError("request lost"))
        return jsonResponse({ runId, state: "succeeded", versionId: VERSION_ID })
      }
      const submitted = runs[0]
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: [runs.length > 1
        ? { ...ready, requestId: submitted.requestId, command: submitted }
        : { requestId: submitted.requestId, status: "unavailable" }] })
      return detail(runs.length > 1 ? [marker(submitted)] : [])
    })
    fillBrief()
    const check = await screen.findByRole("button", { name: "Check status" })
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
    fireEvent.change(composer(), { target: { value: "A separate question" } })
    fireEvent.click(check)
    const retry = await screen.findByRole("button", { name: "Retry" })
    expect(runs).toHaveLength(1)
    await act(async () => { fireEvent.click(retry); fireEvent.click(retry) })
    await screen.findByText(version.body)
    expect(runs).toEqual([{ ...command, requestId: expect.any(String) }, runs[0]])
    const writes = fetchMock.mock.calls.filter(([, init]) => init.method === "POST")
    expect(writes.map(([url]) => url)).toEqual(["/api/studio/conversations", `/api/offers/${command.offerId}/promotions`,
      `/api/actions/${ACTION_ID}/run`, `/api/actions/${ACTION_ID}/run`])
    expect(composer()).toHaveValue("A separate question")
    expect(button(t.composer.send)).toBeEnabled()
  })

  it("never enables resubmission on unavailable status without a successful history check", async () => {
    let submitted!: CampaignCommand
    let historyReads = 0
    installFetch((url, init) => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA })
      if (url.endsWith("/promotions")) return jsonResponse(created)
      if (url.endsWith("/run")) {
        submitted = bodyOf(init).campaign
        return Promise.reject(new TypeError("connection lost"))
      }
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: [{ requestId: submitted.requestId, status: "unavailable" }] })
      historyReads++
      return jsonResponse({ error: "unavailable" }, 503)
    })
    fillBrief()
    fireEvent.click(await screen.findByRole("button", { name: "Check status" }))
    await screen.findByRole("button", { name: "Check status" })
    expect(historyReads).toBe(2)
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/run"))).toHaveLength(1)
  })

  it("rechecks a second tab return while an earlier identity response is still in flight", async () => {
    let release!: (value: Response) => void
    const original = new Promise<Response>(resolve => { release = resolve })
    let checks = 0
    installFetch(() => ++checks === 1 ? original : new Response(null, { status: 403 }))
    render(<StudioView {...baseProps({ campaignInputs })} />)
    fireEvent.change(screen.getByLabelText(/What should this promotion achieve/), { target: { value: "Private goal" } })
    await act(async () => { window.dispatchEvent(new Event("focus")) })
    expect(checks).toBe(1)
    await act(async () => { window.dispatchEvent(new Event("focus")) })
    await act(async () => { release(new Response(null, { status: 204 })) })
    expect(checks).toBe(2)
    expect(screen.queryByDisplayValue("Private goal")).toBeNull()
    expect(screen.getByRole("alert")).toHaveTextContent(t.errors.not_found)
  })

  it("clears the mounted brief and ordinary draft when focus detects another account", async () => {
    installFetch(() => new Response(null, { status: 403 }))
    const router = { push, pathname: "/en/owner/kam-man-house/conversation", asPath: "/en/owner/kam-man-house/conversation" }
    render(<RouterContext.Provider value={router as unknown as NextRouter}>
      <StudioView {...baseProps({ campaignInputs })} />
    </RouterContext.Provider>)
    fireEvent.change(screen.getByLabelText(/What should this promotion achieve/), { target: { value: "Private goal" } })
    fireEvent.change(composer(), { target: { value: "Private follow-up" } })
    await act(async () => { window.dispatchEvent(new Event("focus")) })
    expect(screen.queryByDisplayValue("Private goal")).toBeNull()
    expect(screen.queryByDisplayValue("Private follow-up")).toBeNull()
    expect(screen.getByRole("alert")).toHaveTextContent(t.errors.not_found)
    const back = screen.getByRole("link", { name: t.header.back })
    expect(back).toHaveAttribute("href", "/en/owner/kam-man-house")
    // Observe whether the router already intercepted this click before we
    // prevent jsdom itself from following the link.
    let intercepted = false
    window.addEventListener("click", event => {
      intercepted = event.defaultPrevented
      event.preventDefault()
    }, { once: true })
    fireEvent.click(back)
    expect(intercepted).toBe(false)
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/studio/conversations?workspaceId=ws-1",
      expect.objectContaining({ method: "HEAD", cache: "no-store" }))
    expect(new Headers(fetchMock.mock.calls[0][1].headers).get("x-sme-expected-actor")).toBe("user-1")
  })

  it("pins chat creation, promotion and generation to the mounted member and clears a mismatched promotion", async () => {
    installFetch(url => url.endsWith("/conversations") ? jsonResponse({ conversation: conversationA }) :
      jsonResponse({ error: "actor_changed" }, 403))
    fillBrief()
    await act(async () => {})
    expect(screen.queryByDisplayValue(" Lunch crowds ")).toBeNull()
    expect(screen.getByRole("alert")).toHaveTextContent(t.errors.not_found)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/studio/conversations", `/api/offers/${command.offerId}/promotions`])
  })

  it("a lost response recovers without another run even after a full page of intervening messages", async () => {
    let submitted!: CampaignCommand
    let connected = false
    installFetch((url, init) => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA }, 201)
      if (url.endsWith("/promotions")) return jsonResponse(created, 201)
      if (url.endsWith("/run")) {
        submitted = bodyOf(init).campaign
        return Promise.reject(new TypeError("connection lost"))
      }
      if (!connected) return Promise.reject(new TypeError("offline"))
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: [{ ...ready, requestId: submitted.requestId, command: submitted }] })
      return url.includes("beforeSeq=2") ? detail([marker(submitted)]) :
        detail(Array.from({ length: 50 }, (_, i) => userMessage(i + 2, "Later " + i)), true)
    })
    fillBrief()
    const check = await screen.findByRole("button", { name: "Check status" })
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
    connected = true
    fireEvent.click(check)
    await screen.findByText(version.body)
    expect(screen.getByText("Later 49")).toBeInTheDocument()
    const calls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(calls.filter(url => url.endsWith("/run"))).toHaveLength(1)
    expect(calls[3]).toContain(conversationA.id + "?workspaceId=")
    expect(calls.at(-1)).toContain("requestId=" + submitted.requestId)
  })

  it("lets the owner inspect a reused version before any new run", async () => {
    installFetch(url => url.endsWith("/conversations") ? jsonResponse({ conversation: conversationA }) :
      jsonResponse({ actions: [{ ...created.actions[0], created: false, latestVersion: { ...version, offerRevision: 2 } }] }))
    fillBrief()
    await screen.findByText(version.body)
    expect(button("Continue from version 1")).toBeEnabled()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    fireEvent.click(button("Cancel"))
    expect(screen.getByLabelText(/What should this promotion achieve/)).toHaveValue(" Lunch crowds ")
  })

  it("continues only from the inspected version with the original submitted brief", async () => {
    let submitted!: CampaignCommand
    installFetch((url, init) => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA })
      if (url.endsWith("/promotions")) return jsonResponse({ actions: [
        { ...created.actions[0], created: false, latestVersion: { ...version, offerRevision: 2 } },
      ] })
      if (url.endsWith("/run")) {
        submitted = bodyOf(init).campaign
        return jsonResponse({ runId, state: "succeeded" })
      }
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: [
        { ...ready, version: latestEdit, command: submitted, requestId: submitted.requestId },
      ] })
      return detail([marker(submitted)])
    })
    fillBrief()
    fireEvent.click(await screen.findByRole("button", { name: "Continue from version 1" }))
    await screen.findByText(latestEdit.body)
    expect(submitted).toEqual({ ...command, requestId: expect.any(String), baseVersionId: VERSION_ID })
    fireEvent.click(await screen.findByRole("button", { name: "New brief" }))
    expect(screen.getByLabelText(/What should this promotion achieve/)).toHaveValue("")
    expect(window.location.search).toContain("ask=promote_offer")
    expect(window.location.search).not.toContain("chat=")
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(3)
  })

  it("keeps the bound brief editable after a definite preflight refusal", async () => {
    installFetch(url => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA })
      if (url.endsWith("/promotions")) return jsonResponse(created)
      if (url.endsWith("/run")) return jsonResponse({ error: "ai_paused" }, 503)
      return detail([])
    })
    fillBrief()
    await screen.findByText("AI drafting is paused.")
    expect(screen.getByLabelText(/What should this promotion achieve/)).toHaveValue(" Lunch crowds ")
    expect(button("Prepare draft")).toBeDisabled()
    expect(screen.getByRole("link", { name: "Open Tasks" })).toHaveAttribute("href", "/en/owner/kam-man-house/actions?location=all")
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/run"))).toHaveLength(1)
  })

  it("shows the submitted instruction as the owner's turn and keeps later typing separate during recovery", async () => {
    let disconnect!: () => void
    installFetch(url => {
      if (url.endsWith("/run")) return new Promise<Response>((_, reject) => { disconnect = () => reject(new TypeError("lost")) })
      if (url.includes("/campaigns?") && !disconnect) return jsonResponse({ campaigns: [ready] })
      return jsonResponse({ error: "unavailable" }, 503)
    })
    render(<StudioView {...resumed} />)
    fireEvent.click(await screen.findByRole("button", { name: "Refine in chat" }))
    fireEvent.change(composer(), { target: { value: "Make this shorter" } })
    fireEvent.click(button(t.composer.send))
    expect(within(screen.getByRole("article", { name: t.message.you })).getByText("Make this shorter")).toBeVisible()
    expect(composer()).toBeDisabled()
    await act(async () => disconnect())
    await screen.findByRole("button", { name: "Check status" })
    expect(composer()).toHaveValue("")
    fireEvent.change(composer(), { target: { value: "Unsent follow-up" } })
    expect(button(t.composer.send)).toBeDisabled()
    expect(screen.queryByText("Refine version 1")).toBeNull()
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/run"))).toHaveLength(1)
  })

  it("allows one explicit new request after a settled failure and checks never submit", async () => {
    const runs: CampaignCommand[] = []
    let pending = true
    installFetch((url, init) => {
      if (url.includes("/campaigns?")) {
        const campaigns = [{ ...ready, status: "failed", usagePending: pending, retryable: !pending }]
        return jsonResponse({ campaigns: runs.length ? [...campaigns, { ...ready, command: runs[0], requestId: runs[0].requestId }] : campaigns })
      }
      if (url.endsWith("/run")) {
        runs.push(bodyOf(init).campaign)
        return jsonResponse({ runId, state: "succeeded" })
      }
      return detail(runs.length ? [marker(), marker(runs[0], 2)] : [marker()])
    })
    render(<StudioView {...resumed} />)
    const check = await screen.findByRole("button", { name: "Check status" })
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
    pending = false
    fireEvent.click(check)
    const retry = await screen.findByRole("button", { name: "Retry" })
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
    fireEvent.click(retry)
    fireEvent.click(retry)
    await screen.findByText(version.body)
    expect(runs).toEqual([{ ...command, requestId: expect.not.stringMatching(requestId) }])
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
  })

  it("can bridge history after status finds a committed request while history is disconnected", async () => {
    let submitted!: CampaignCommand
    let connected = false
    installFetch((url, init) => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA })
      if (url.endsWith("/promotions")) return jsonResponse(created)
      if (url.endsWith("/run")) {
        submitted = bodyOf(init).campaign
        return Promise.reject(new TypeError("lost"))
      }
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: [{ ...ready, requestId: submitted.requestId, command: submitted }] })
      if (!connected) return jsonResponse({ error: "unavailable" }, 503)
      return detail([marker(submitted), userMessage(2, "Intervening question")])
    })
    fillBrief()
    await screen.findByText(version.body)
    connected = true
    fireEvent.click(button("Check status"))
    await screen.findByText("Intervening question")
    expect(await screen.findByRole("button", { name: "Refine in chat" })).toBeEnabled()
    expect(screen.getAllByText(version.body)).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/run"))).toHaveLength(1)
  })

  it("discards a late status response on a scope change and clears sensitive state on access loss", async () => {
    let complete!: (response: Response) => void
    installFetch(() => new Promise<Response>(resolve => { complete = resolve }))
    const view = render(<StudioView {...resumed} />)
    view.rerender(<StudioView {...baseProps({ locationSlug: "yik-yam" })} />)
    await act(async () => { complete(jsonResponse({ campaigns: [ready] })) })
    expect(screen.queryByText(version.body)).toBeNull()
    installFetch(() => jsonResponse({ error: "forbidden" }, 403))
    view.rerender(<StudioView {...resumed} />)
    await screen.findByText(t.errors.not_found)
    expect(screen.queryByRole("log")).toBeNull()
    expect(screen.queryByDisplayValue(command.brief.goal)).toBeNull()
  })

  it("clears a private refinement on a workspace role downgrade even if the chat still belongs to this reader", async () => {
    installFetch(() => jsonResponse({ campaigns: [ready] }))
    const view = render(<StudioView {...resumed} />)
    fireEvent.click(await screen.findByRole("button", { name: "Refine in chat" }))
    fireEvent.change(composer(), { target: { value: "Private revision" } })
    view.rerender(<StudioView {...resumed} role="viewer" />)
    await screen.findByText(version.body)
    expect(screen.queryByDisplayValue("Private revision")).toBeNull()
    view.rerender(<StudioView {...resumed} />)
    await screen.findByText(version.body)
    expect(screen.queryByDisplayValue("Private revision")).toBeNull()
    expect(screen.queryByText("Refine version 1")).toBeNull()
  })

  it("refreshes an edited version on return from review and refuses to retarget an unsent instruction", async () => {
    let edited = false
    installFetch(() => jsonResponse({ campaigns: [edited ? { ...ready, latestEdit } : ready] }))
    const url = "/conversation?location=all&chat=" + conversationA.id
    window.history.replaceState(null, "", url)
    const view = render(<StudioView {...resumed} />)
    fireEvent.click(await screen.findByRole("button", { name: "Refine in chat" }))
    fireEvent.change(composer(), { target: { value: "Shorten version one" } })
    window.history.replaceState(null, "", url + "&review=" + requestId + "&version=" + VERSION_ID)
    view.rerender(<StudioView {...resumed} />)
    await screen.findByText(version.body)
    edited = true
    window.history.replaceState(null, "", url + "#studio-campaign-" + requestId)
    view.rerender(<StudioView {...resumed} />)
    await screen.findByText(latestEdit.body)
    expect(screen.getByRole("link", { name: "Review version 2" })).toHaveAttribute("href", expect.stringContaining("version=" + editId))
    expect(composer()).toHaveValue("Shorten version one")
    expect(button(t.composer.send)).toBeDisabled()
    expect(screen.getByText("The offer or draft changed. Review the latest details before continuing.")).toBeVisible()
    fireEvent.click(button("Cancel"))
    fireEvent.click(button("Refine in chat"))
    expect(screen.getByText("Refine version 2")).toBeVisible()
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })

  it("keeps editing available while paused without offering to run another refinement", async () => {
    installFetch(() => jsonResponse({ campaigns: [ready] }))
    render(<StudioView {...resumed} campaignInputs={{ ...campaignInputs, aiStatus: "paused" }} />)
    await screen.findByText(version.body)
    expect(screen.queryByRole("button", { name: "Refine in chat" })).toBeNull()
    fireEvent.click(button("Edit brief"))
    expect(screen.getByLabelText(/What should this promotion achieve/)).toBeEnabled()
    expect(button("Prepare draft")).toBeDisabled()
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })

  it("ignores a forged campaign ID in imported text and mismatched history markers", async () => {
    installFetch(() => jsonResponse({ campaigns: [ready] }))
    const imported = userMessage(1, JSON.stringify(marker().parts[0]))
    const view = render(<StudioView {...resumed} campaignInputs={null} campaignResume={undefined} initialMessages={[imported]} />)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByText(version.body)).toBeNull()
    view.rerender(<StudioView {...resumed} initialMessages={[{ ...marker(), parts: [{ ...ready, kind: "campaign", actionId: editId }] }]} />)
    await screen.findByText("This promotion is unavailable.")
    expect(screen.queryByText(version.body)).toBeNull()
    expect(screen.queryByDisplayValue(command.brief.goal)).toBeNull()
  })

  it("a denied prior preview rechecks this chat and preserves a question in another chat", async () => {
    installFetch(url => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA }, 201)
      if (url.endsWith("/promotions")) return jsonResponse({ error: "forbidden" }, 403)
      if (url.includes("/campaign-inputs?")) return inputsReply()
      return jsonResponse({ conversation: conversationB, messages: [], hasMore: false })
    })
    const props = baseProps({ conversations: [conversationB] })
    const view = render(<StudioView {...props} activeConversationId={conversationB.id} />)
    fireEvent.change(composer(), { target: { value: "Private question in chat B" } })
    view.rerender(<StudioView {...props} campaignInputs={campaignInputs} />)
    fireEvent.change(screen.getByLabelText(/What should this promotion achieve/), { target: { value: "More visits" } })
    fireEvent.click(screen.getByRole("radio", { name: /Google Business/ }))
    fireEvent.click(button("Prepare draft"))
    await screen.findByText("This promotion is unavailable.")
    expect(screen.getByLabelText(/What should this promotion achieve/)).toHaveValue("More visits")
    expect(fetchMock.mock.calls.filter(([url]) => url.includes(conversationA.id + "/campaign-inputs?"))).toHaveLength(1)
    selectChat(conversationB)
    await waitFor(() => expect(composer()).toHaveValue("Private question in chat B"))
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(2)
  })

  it("a denied prior preview still clears the reader when current scope is revoked", async () => {
    installFetch(url => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA })
      return jsonResponse({ error: "forbidden" }, 403)
    })
    fillBrief()
    await screen.findByText(t.errors.not_found)
    expect(fetchMock.mock.calls.at(-1)?.[0]).toContain(conversationA.id + "/campaign-inputs?")
    expect(screen.queryByRole("log")).toBeNull()
  })

  it("rechecks every denied prior preview and cannot reuse a previously valid permission snapshot", async () => {
    let authorized = true
    installFetch(url => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA })
      if (url.includes("/campaign-inputs?") && authorized) return inputsReply()
      return jsonResponse({ error: "forbidden" }, 403)
    })
    fillBrief()
    await screen.findByText("This promotion is unavailable.")
    authorized = false
    fireEvent.click(button("Prepare draft"))
    await screen.findByText(t.errors.not_found)
    expect(fetchMock.mock.calls.filter(([url]) => url.includes("/campaign-inputs?"))).toHaveLength(2)
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/run"))).toBe(false)
  })

  it("restores a cancelled preview from the bound slot on rail return without resubmitting", async () => {
    installFetch(url => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA })
      if (url.endsWith("/promotions")) return jsonResponse({ actions: [
        { ...created.actions[0], created: false, latestVersion: { ...version, offerRevision: 2 } },
      ] })
      if (url.includes("/campaign-inputs?")) return inputsReply({ ...campaignInputs, offers: [{ ...campaignInputs.offers[0], details: "Refreshed details" }] })
      return jsonResponse({ conversation: url.includes(conversationB.id) ? conversationB : conversationA, messages: [], hasMore: false })
    })
    render(<StudioView {...baseProps({ conversations: [conversationB], campaignInputs })} />)
    fireEvent.change(screen.getByLabelText(/What should this promotion achieve/), { target: { value: "Bring back lunch" } })
    fireEvent.click(screen.getByRole("radio", { name: /Google Business/ }))
    fireEvent.click(button("Prepare draft"))
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))
    selectChat(conversationB)
    await waitFor(() => expect(window.location.search).toContain(conversationB.id))
    expect(screen.queryByDisplayValue("Bring back lunch")).toBeNull()
    selectChat(conversationA)
    await screen.findByText("Refreshed details")
    expect(screen.getByText("Price")).toBeInTheDocument()
    expect(screen.getByText("HK$88")).toBeInTheDocument()
    expect(screen.getByText("Valid")).toBeInTheDocument()
    expect(screen.getByText("What the offer includes")).toBeInTheDocument()
    expect(screen.getByText("Terms")).toBeInTheDocument()
    expect(screen.queryByText("Rice and tea")).toBeNull()
    expect(screen.getByLabelText(/What should this promotion achieve/)).toHaveValue("Bring back lunch")
    expect(screen.getByRole("radio", { name: /Google Business/ })).toBeChecked()
    expect(button("Prepare draft")).toBeEnabled()
    expect(composer()).not.toHaveFocus()
    expect(fetchMock.mock.calls.filter(([url]) => url.includes("/campaign-inputs?"))).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(2)
  })

  it("reloads confirmed facts when a higher-revision campaign input returns from Offers", () => {
    const refreshed = {
      ...campaignInputs,
      offers: [{ ...campaignInputs.offers[0], revision: 3, details: "Refreshed details" }],
    }
    const view = render(<StudioView {...baseProps({ campaignInputs })} />)
    expect(screen.getByText("Rice and tea")).toBeInTheDocument()
    view.rerender(<StudioView {...baseProps({ campaignInputs: refreshed })} />)
    expect(screen.getByText("Refreshed details")).toBeInTheDocument()
    expect(screen.queryByText("Rice and tea")).toBeNull()
    expect(screen.getByText("Price")).toBeInTheDocument()
    expect(screen.getByText("HK$88")).toBeInTheDocument()
    expect(screen.getByText("Valid")).toBeInTheDocument()
    expect(screen.getByText("What the offer includes")).toBeInTheDocument()
    expect(screen.getByText("Terms")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Edit this offer" })).toBeInTheDocument()
  })

  it.each(["authorized", "offline", "revoked"] as const)("a pilot 404 for a cancelled preview rechecks chat access (%s)", async outcome => {
    installFetch(url => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA })
      if (url.endsWith("/promotions")) return jsonResponse({ actions: [
        { ...created.actions[0], created: false, latestVersion: { ...version, offerRevision: 2 } },
      ] })
      if (url.includes("/campaign-inputs?")) return jsonResponse({ error: "not_found" }, 404)
      if (url.includes("limit=1") && outcome !== "authorized") return outcome === "offline"
        ? jsonResponse({ error: "unavailable" }, 503) : jsonResponse({ error: "not_found" }, 404)
      return jsonResponse({ conversation: url.includes(conversationB.id) ? conversationB : conversationA, messages: [], hasMore: false })
    })
    render(<StudioView {...baseProps({ conversations: [conversationB], campaignInputs })} />)
    fireEvent.change(screen.getByLabelText(/What should this promotion achieve/), { target: { value: "Lunch visits" } })
    fireEvent.click(screen.getByRole("radio", { name: /Google Business/ }))
    fireEvent.click(button("Prepare draft"))
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))
    selectChat(conversationB)
    await waitFor(() => expect(window.location.search).toContain(conversationB.id))
    fireEvent.change(composer(), { target: { value: "My other unsent draft" } })
    selectChat(conversationA)
    if (outcome === "revoked") await screen.findByText(t.errors.not_found)
    else if (outcome === "offline") await screen.findByRole("button", { name: "Check status" })
    else await screen.findByText("This promotion is unavailable.")
    expect(fetchMock.mock.calls.at(-1)?.[0]).toContain(conversationA.id + "?workspaceId=ws-1&limit=1")
    expect(screen.queryByRole("button", { name: "Prepare draft" })).toBeNull()
    if (outcome === "revoked") expect(screen.queryByRole("log")).toBeNull()
    else {
      expect(composer()).toBeEnabled()
      selectChat(conversationB)
      await waitFor(() => expect(composer()).toHaveValue("My other unsent draft"))
    }
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(2)
  })

  it("returns focus to the unavailable card after a pilot rollback without exposing the brief", async () => {
    installFetch(url => url.includes("/campaigns?") ? jsonResponse({ error: "not_found" }, 404)
      : jsonResponse({ conversation: conversationA, messages: [marker()], hasMore: false }))
    window.history.replaceState(null, "", "/conversation?location=all&chat=" + conversationA.id + "#studio-campaign-" + requestId)
    render(<StudioView {...resumed} />)
    await screen.findByText("This promotion is unavailable.")
    expect(document.getElementById("studio-campaign-" + requestId)).toHaveFocus()
    expect(screen.queryByText(command.brief.goal)).toBeNull()
    expect(window.location.hash).toBe("")
  })

  it.each(["authorized", "offline", "viewer", "revoked"] as const)("a status pilot 404 only revokes on confirmed chat loss (%s)", async outcome => {
    installFetch(url => {
      if (url.includes("/campaigns?") || outcome === "revoked") return jsonResponse({ error: "not_found" }, 404)
      if (outcome === "offline") return jsonResponse({ error: "unavailable" }, 503)
      return jsonResponse({ conversation: outcome === "viewer" ? { ...conversationA, accessRole: "viewer" } : conversationA,
        messages: [marker()], hasMore: false })
    })
    render(<StudioView {...resumed} />)
    if (outcome === "revoked") await screen.findByText(t.errors.not_found)
    else {
      if (outcome === "offline") await screen.findByRole("button", { name: "Check status" })
      else await screen.findByText("This promotion is unavailable.")
      expect(composer().disabled).toBe(outcome === "viewer")
      expect(screen.queryByRole("button", { name: "Edit brief" })).toBeNull()
      expect(screen.queryByText(command.brief.goal)).toBeNull()
    }
    expect(fetchMock.mock.calls.some(([url]) => url.includes(conversationA.id + "?workspaceId=ws-1&limit=1"))).toBe(true)
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })

  it.each(["promotions", "run"])("a pilot 404 during %s checks the chat without repeating the write", async step => {
    installFetch(url => {
      if (url.endsWith("/conversations")) return jsonResponse({ conversation: conversationA })
      if (url.endsWith("/" + step)) return jsonResponse({ error: "not_found" }, 404)
      if (url.endsWith("/promotions")) return jsonResponse(created)
      return detail([])
    })
    fillBrief()
    await screen.findByText("This promotion is unavailable.")
    expect(composer()).toBeEnabled()
    expect(screen.queryByRole("button", { name: "Prepare draft" })).toBeNull()
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/" + step))).toHaveLength(1)
    expect(fetchMock.mock.calls.at(-1)?.[0]).toContain(conversationA.id + "?workspaceId=ws-1")
  })

  it("loads scoped inputs for an older marker only after the marker is authorized", async () => {
    installFetch(url => {
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: [ready] })
      if (url.includes("/campaign-inputs?")) return inputsReply()
      return detail([marker()])
    })
    const messages = Array.from({ length: 50 }, (_, i) => userMessage(i + 2, "Later " + i))
    render(<StudioView {...resumed} campaignInputs={null} campaignResume={undefined} initialMessages={messages} initialHasMore />)
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(button(t.thread.loadEarlier))
    fireEvent.click(await screen.findByRole("button", { name: "Edit brief" }))
    expect(await screen.findByLabelText(/What should this promotion achieve/)).toHaveValue(command.brief.goal)
    expect(button("Prepare draft")).toBeEnabled()
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      expect.stringContaining("beforeSeq=2"), expect.stringContaining("/campaigns?"),
      expect.stringContaining(conversationA.id + "/campaign-inputs?workspaceId=ws-1&locale=en"),
    ])
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })

  it("keeps late inputs for a bound slot out of another chat", async () => {
    let resolve!: (response: Response) => void
    installFetch(url => {
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: [ready] })
      if (url.includes("/campaign-inputs?")) return new Promise<Response>(done => { resolve = done })
      return jsonResponse({ conversation: conversationB, messages: [], hasMore: false })
    })
    render(<StudioView {...resumed} campaignInputs={null} campaignResume={undefined} />)
    await waitFor(() => expect(resolve).toBeDefined())
    selectChat(conversationB)
    await waitFor(() => expect(window.location.search).toContain(conversationB.id))
    await act(async () => resolve(inputsReply()))
    expect(screen.queryByText("Rice and tea")).toBeNull()
    expect(screen.queryByRole("button", { name: "Edit brief" })).toBeNull()
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })

  it("blocks an older version of the same action while usage is unsettled and reopens it after Check status", async () => {
    const next = { ...command, requestId: editId, baseVersionId: VERSION_ID, refinement: "Shorter" }
    const messages = [marker(), marker(next, 2)]
    let unsettled = true
    installFetch(url => url.includes("/campaigns?") ? jsonResponse({ campaigns: [ready,
      { ...ready, requestId: next.requestId, command: next, status: "failed", usagePending: unsettled, retryable: !unsettled },
    ] }) : detail(messages))
    render(<StudioView {...resumed} initialMessages={messages} campaignResume={next} />)
    const check = await screen.findByRole("button", { name: "Check status" })
    expect(screen.getByRole("link", { name: "Review version 1" })).toBeVisible()
    for (const name of ["Refine in chat", "Edit brief", "Retry"]) expect(screen.queryByRole("button", { name })).toBeNull()
    unsettled = false
    fireEvent.click(check)
    await screen.findByRole("button", { name: "Retry" })
    expect(button("Refine in chat")).toBeEnabled()
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })

  it("allows a separate brief from a changed offer without a stale command, retaining chat edits", async () => {
    const changed = { ...ready, status: "changed", usagePending: false, command: undefined, canStartBrief: true }
    installFetch(() => jsonResponse({ campaigns: [changed] }))
    const props = { ...resumed, campaignInputs: null, campaignResume: undefined }
    const view = render(<StudioView {...props} />)
    fireEvent.change(composer(), { target: { value: "Unsent chat question" } })
    fireEvent.click(await screen.findByRole("button", { name: "New brief" }))
    expect(window.location.search).toContain("ask=promote_offer")
    expect(window.location.search).not.toContain("chat=")
    view.rerender(<StudioView {...baseProps({ campaignInputs })} />)
    expect(screen.getByLabelText(/What should this promotion achieve/)).toHaveValue("")
    expect(screen.getByRole("radio", { name: /Google Business/ })).not.toBeChecked()
    view.rerender(<StudioView {...props} />)
    await waitFor(() => expect(composer()).toHaveValue("Unsent chat question"))
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })

  it("keeps the changed offer path closed for a reader without fresh-brief authority", async () => {
    installFetch(() => jsonResponse({ campaigns: [{
      ...ready, status: "changed", command: undefined, canStartBrief: false, usagePending: false,
    }] }))
    render(<StudioView {...resumed} campaignInputs={null} campaignResume={undefined} />)
    await screen.findByText(/offer or draft changed/)
    expect(screen.queryByRole("button", { name: "New brief" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("an unsettled action does not block a different action in the chat", async () => {
    const other = { ...command, requestId: editId, channel: "instagram" as const }
    const otherMarker = { ...marker(other, 2), parts: [{ kind: "campaign" as const, requestId: editId, runId, actionId: editId }] }
    installFetch(() => jsonResponse({ campaigns: [
      { ...ready, status: "failed", usagePending: true },
      { ...ready, requestId: editId, actionId: editId, channel: "instagram", command: other },
    ] }))
    render(<StudioView {...resumed} initialMessages={[marker(), otherMarker]} campaignResume={other} />)
    await screen.findByRole("button", { name: "Check status" })
    fireEvent.click(button("Refine in chat"))
    expect(screen.getByText("Refine version 1")).toBeVisible()
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })

  it("allows a read-only member to check a pending result without enabling generation", async () => {
    const viewer = { ...conversationA, shared: true, accessRole: "viewer" as const }
    let checked = false
    installFetch(url => {
      if (url.includes("/campaigns?")) return jsonResponse({ campaigns: [checked ? { ...ready, command: undefined } :
        { ...ready, status: "pending", usagePending: false, command: undefined }] })
      checked = true
      return jsonResponse({ conversation: viewer, messages: [marker()], hasMore: false })
    })
    render(<StudioView {...resumed} conversations={[viewer]} campaignInputs={null} campaignResume={undefined} />)
    const check = await screen.findByRole("button", { name: "Check status" })
    expect(check).toBeEnabled()
    fireEvent.click(check)
    await screen.findByText(version.body)
    expect(composer()).toBeDisabled()
    expect(screen.queryByRole("button", { name: "Refine in chat" })).toBeNull()
    expect(screen.queryByRole("link", { name: "Review version 1" })).toBeNull()
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })

  it("keeps promotion choices separate through a branch switch and back", async () => {
    installFetch(() => jsonResponse({ conversations: [] }))
    window.history.replaceState(null, "", "/conversation?new=1&ask=promote_offer&location=all")
    const props = baseProps({ campaignInputs })
    const view = render(<StudioView {...props} />)
    fireEvent.change(screen.getByLabelText(/What should this promotion achieve/), { target: { value: "Lunch crowds" } })
    fireEvent.click(screen.getByRole("radio", { name: /Google Business/ }))
    fireEvent.click(screen.getByRole("button", { name: "Switch location" }))
    const picker = screen.getByRole("combobox", { name: t.context.location })
    expect(picker).toHaveFocus()
    fireEvent.change(picker, { target: { value: "yik-yam" } })
    await waitFor(() => expect(window.location.search).toContain("location=yik-yam"))
    expect(window.location.search).toContain("ask=promote_offer")
    expect(screen.queryByText("HK$88")).toBeNull()
    expect(screen.queryByDisplayValue("Lunch crowds")).toBeNull()
    expect(picker).toBeEnabled()
    const other = { ...campaignInputs, locationSlug: "yik-yam", offers: [], offerCount: 0, status: "no_offers" as const }
    view.rerender(<StudioView {...props} locationSlug="yik-yam" campaignInputs={other} />)
    expect(screen.getByRole("link", { name: "Open Offers" })).toHaveAttribute("href", "/en/owner/kam-man-house/actions/new?mode=offer&location=yik-yam")
    fireEvent.change(composer(), { target: { value: "My notes" } })
    fireEvent.click(screen.getByRole("button", { name: "Plan in chat" }))
    expect(composer().value).toMatch(/^My notes\n.+/)
    expect(composer()).toHaveFocus()
    expect(fetchMock.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true)
    view.rerender(<StudioView {...props} />)
    expect(screen.getByLabelText(/What should this promotion achieve/)).toHaveValue("Lunch crowds")
    expect(screen.getByRole("radio", { name: /Google Business/ })).toBeChecked()
    expect(composer()).toHaveValue("")
  })

  it("hides the brief for inconsistent scope, lost rights or New chat", () => {
    const props = baseProps({ campaignInputs })
    const view = render(<StudioView {...props} locationSlug="yik-yam" />)
    expect(screen.queryByText("HK$88")).toBeNull()
    view.rerender(<StudioView {...props} role="viewer" />)
    expect(screen.queryByText("HK$88")).toBeNull()
    view.rerender(<StudioView {...props} />)
    expect(screen.getByText("HK$88")).toBeInTheDocument()
    const main = within(screen.getByRole("region", { name: t.nav.aria }))
    fireEvent.click(main.getByRole("button", { name: t.header.newChat }))
    expect(screen.queryByText("HK$88")).toBeNull()
    expect(screen.getByRole("heading", { name: t.empty.title })).toBeInTheDocument()
  })
})

describe("StudioView ??empty state and first conversation", () => {
  it("shows a genuine question with starters and the authority boundary", () => {
    installFetch(() => jsonResponse({ conversations: [] }))
    render(<StudioView {...baseProps()} />)
    expect(screen.getByRole("heading", { name: t.empty.title })).toBeInTheDocument()
    expect(screen.getByText(t.empty.body)).toBeInTheDocument()
    expect(screen.getByText(t.empty.boundary)).toBeInTheDocument()
    for (const chip of chips) expect(screen.getByRole("button", { name: chip.label })).toBeInTheDocument()
    // No approve / export / publish control exists anywhere on the surface.
    for (const pattern of [/approve/i, /export/i, /publish/i]) {
      expect(screen.queryByRole("button", { name: pattern })).toBeNull()
      expect(screen.queryByRole("link", { name: pattern })).toBeNull()
    }
  })

  it("links owners to the existing action creation page from the context panel", () => {
  render(<StudioView {...baseProps({ locationSlug: "primary", locations: [{ id: "loc-1", slug: "primary", name: "Primary" }] })} />)
  expect(screen.getByRole("link", { name: t.context.newAction })).toHaveAttribute(
    "href",
    "/en/owner/kam-man-house/actions/new?location=primary",
  )
})

it("links each open action in the context panel to its detail page", () => {
  render(<StudioView {...baseProps({ locationSlug: "primary", locations: [{ id: "loc-1", slug: "primary", name: "Primary" }] })} />)
  expect(screen.getByRole("link", { name: "Reply to the waiting review" })).toHaveAttribute(
    "href",
    `/en/owner/kam-man-house/actions/${ACTION_ID}?location=primary`,
  )
})

  it.each([true, false])("keeps Instagram among three generic starters, defaults provided %s", provided => {
    render(<StudioView {...baseProps({ chips: provided ? t.empty.starters : [] })} />)
    const starter = t.empty.starters.find(chip => chip.id === "starter_ig")!
    const list = within(screen.getByRole("list", { name: t.empty.eyebrow }))
    expect(list.getAllByRole("button")).toHaveLength(3)
    expect(list.getByRole("button", { name: starter.label })).toBeInTheDocument()
    expect(starter.message).toContain("instead of inventing")
  })

  for (const locale of ["en", "zh-HK", "zh-TW"] as const) {
    for (const [askKey, initialGoalId] of [
      ["write_ig", "starter_ig"], ["reply_reviews", "starter_draft"], ["plan_week", "starter_week"],
    ] as const) {
      it.each([true, false])(`prepares ${askKey} once in ${locale} without a request, briefing %s`, fromBrief => {
        installFetch(() => jsonResponse({ error: "unexpected" }, 500))
        const text = studioText(locale)
        const defaults = text.empty.starters
        const goal = defaults.find(chip => chip.id === initialGoalId)!
        const starters = resolveStudioStarters({ askKey, defaults, briefing: fromBrief ? [defaults[0], goal] : undefined })
        const props = baseProps({ locale, chips: starters, initialGoalId })
        render(<StrictMode><StudioView {...props} /></StrictMode>)
        const editor = screen.getByLabelText(text.composer.label)
        expect(editor).toHaveValue(goal.message)
        const buttons = within(screen.getByRole("list", { name: text.empty.eyebrow })).getAllByRole("button")
        expect(buttons[0]).toHaveAccessibleName(goal.label)
        expect(buttons.length).toBeLessThanOrEqual(3)
        expect(new Set(buttons.map(button => button.textContent)).size).toBe(buttons.length)
        fireEvent.click(buttons[0])
        expect(editor).toHaveValue(goal.message)
        expect(editor).toHaveFocus()
        fireEvent.change(editor, { target: { value: "" } })
        expect(editor).toHaveValue("")
        expect(fetchMock).not.toHaveBeenCalled()
      })
    }
  }

  it("offers to append to an evidence-only draft", async () => {
    installFetch(url => jsonResponse(url.includes("/documents?") ? { versions: [{ id: "menu", title: "Menu", truncated: false }] } : { records: [] }))
    render(<StudioView {...baseProps({ locationSlug: "yik-yam" })} />)
    fireEvent.click(screen.getByRole("button", { name: t.evidence.title }))
    fireEvent.click(await screen.findByRole("checkbox", { name: "Menu" }))
    fireEvent.click(screen.getByRole("button", { name: "Add “What changed?” to draft" }))
    expect(composer()).toHaveValue(chips[1].message)
    expect(screen.getByRole("button", { name: `${t.evidence.remove}: Menu` })).toBeInTheDocument()
  })

  it("keeps a restored draft, offers to append the goal once and leaves other shops alone", () => {
    installFetch(() => jsonResponse({ error: "unexpected" }, 500))
    const goal = t.empty.starters.find(chip => chip.id === "starter_week")!
    const props = baseProps({ chips: [goal], initialGoalId: goal.id })
    const view = render(<StudioView {...baseProps()} key="start" />, {
      wrapper: ({ children }) => <StudioDraftProvider locale="en" workspaceSlug={WORKSPACE_SLUG}>{children}</StudioDraftProvider>,
    })
    fireEvent.change(composer(), { target: { value: "My own draft" } })
    view.rerender(<StudioView {...props} key="today" />)
    expect(composer()).toHaveValue("My own draft")
    fireEvent.click(screen.getByRole("button", { name: "Add “Plan this week” to draft" }))
    const combined = `My own draft\n${goal.message}`
    expect(composer()).toHaveValue(combined)
    expect(composer()).toHaveFocus()
    view.rerender(<StudioView {...baseProps({ locationSlug: "yik-yam" })} key="other" />)
    expect(composer()).toHaveValue("")
    view.rerender(<StudioView {...props} key="return" />)
    fireEvent.click(screen.getByRole("button", { name: goal.label }))
    expect(composer()).toHaveValue(combined)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("creates a conversation and streams only after the owner sends the edited starter", async () => {
    const assistant = assistantMessage(2, "Start with the unanswered reviews.", [evidencePart])
    const edited = "What should I do first on Friday?"
    installFetch((url, init) => {
      if (url === "/api/studio/conversations" && init.method === "POST") return jsonResponse({ conversation: { ...conversationA, title: "" } }, 201)
      if (url.includes("/messages") && init.method === "POST") {
        return sseResponse([
          { type: "status", stage: "reading" },
          { type: "user", message: userMessage(1, edited) },
          { type: "status", stage: "thinking" },
          { type: "message", message: assistant, conversation: conversationA },
          { type: "done" },
        ])
      }
      if (init.method === "GET") return jsonResponse({ conversation: conversationA, messages: [assistant], hasMore: false })
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps()} />)
    fireEvent.click(screen.getByRole("button", { name: chips[0]!.label }))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(composer()).toHaveValue(chips[0]!.message)
    expect(composer()).toHaveFocus()
    fireEvent.change(composer(), { target: { value: edited } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await waitFor(() => expect(screen.getByText("Start with the unanswered reviews.")).toBeInTheDocument())
    const posted = messagesPostCall()
    expect(posted.body).toEqual({ workspaceId: WORKSPACE_ID, text: edited, turnId: expect.any(String) })
    // The server-authorised evidence is rendered next to the answer.
    expect(screen.getByText("Google Business Profile")).toBeInTheDocument()
    expect(screen.getByText("17 Oct 2026")).toBeInTheDocument()
    // The new conversation is in the rail and the URL names it.
    expect(screen.getByRole("button", { name: conversationA.title })).toBeInTheDocument()
    expect(window.location.search).toContain(`chat=${conversationA.id}`)
  })
})

describe("StudioView ??rail and continuity", () => {
  const locations = [
    { id: "loc-1", slug: "yik-yam", name: "Yik Yam" },
    { id: "loc-2", slug: "tin-hau", name: "Tin Hau" },
  ]
  const branch = { ...conversationB, locationId: "loc-2" }
  function switchTo(value: string) {
    fireEvent.change(screen.getByRole("combobox", { name: t.context.location }), { target: { value } })
  }

  it.each(["document", "brief", "revoked", "offline"] as const)("checks the chat after an evidence 404 (%s)", async outcome => {
    let submitted = false
    let checked = false
    installFetch((url, init) => {
      if (url.includes("/documents?")) return jsonResponse({ versions: submitted && outcome === "document"
        ? [] : [{ id: "menu", title: "Shop menu", truncated: false }] })
      if (url.includes("/search?")) return jsonResponse({ records: submitted && outcome === "brief"
        ? [] : [{ id: "season", approvedAt: "2026-01-01", brief: { en: { title: "Seasonal brief" } } }] })
      if (url.includes("/messages") && init.method === "POST") {
        submitted = true
        return jsonResponse({ error: "not_found" }, 404)
      }
      if (url.startsWith(`/api/studio/conversations/${branch.id}?`) && init.method === "GET") {
        checked = submitted
        if (submitted && outcome === "revoked") return jsonResponse({ error: "not_found" }, 404)
        if (submitted && outcome === "offline") return jsonResponse({ error: "unavailable" }, 503)
        return jsonResponse({ conversation: branch, messages: [], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 503)
    })
    render(<StudioView {...baseProps({ locations, locationSlug: "tin-hau", conversations: [branch] })} />)
    fireEvent.change(composer(), { target: { value: "Unrelated new draft" } })
    fireEvent.click(screen.getByRole("button", { name: branch.title }))
    await waitFor(() => expect(composer()).toHaveValue(""))
    fireEvent.click(screen.getByRole("button", { name: t.evidence.title }))
    fireEvent.click(await screen.findByRole("checkbox", { name: "Shop menu" }))
    fireEvent.click(screen.getByRole("checkbox", { name: "Seasonal brief" }))
    fireEvent.change(composer(), { target: { value: "Save this question" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    const alert = await screen.findByRole("alert")
    expect(checked).toBe(true)
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1)
    if (outcome === "revoked") {
      expect(screen.queryByLabelText(t.composer.label)).toBeNull()
      expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true)
      return
    }
    expect(composer()).toHaveValue("Save this question")
    expect(alert).not.toHaveTextContent(t.errors.not_found)
    if (outcome !== "offline") {
      const remaining = outcome === "document" ? "Seasonal brief" : "Shop menu"
      const removed = outcome === "document" ? "Shop menu" : "Seasonal brief"
      await screen.findByRole("button", { name: `${t.evidence.remove}: ${remaining}` })
      expect(screen.queryByRole("button", { name: `${t.evidence.remove}: ${removed}` })).toBeNull()
    }
    fireEvent.click(screen.getAllByRole("button", { name: t.header.newChat })[0])
    expect(composer()).toHaveValue("Unrelated new draft")
  })

  it.each(["My newer question", ""])("keeps the edit made after Stop when an evidence 404 arrives late (%j)", async edit => {
    let finish!: (response: Response) => void
    let statusReads = 0
    installFetch((url, init) => {
      if (url.includes("/documents?")) return jsonResponse({ versions: statusReads ? [] : [{ id: "menu", title: "Menu", truncated: false }] })
      if (url.includes("/search?")) return jsonResponse({ records: [] })
      if (url.includes("/messages") && init.method === "POST") return new Promise<Response>(resolve => { finish = resolve })
      if (url.includes(branch.id) && init.method === "GET") {
        statusReads++
        return jsonResponse({ conversation: branch, messages: [], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 503)
    })
    render(<StudioView {...baseProps({ locations, locationSlug: "tin-hau", conversations: [branch], activeConversationId: branch.id })} />)
    fireEvent.click(screen.getByRole("button", { name: t.evidence.title }))
    fireEvent.click(await screen.findByRole("checkbox", { name: "Menu" }))
    fireEvent.change(composer(), { target: { value: "Original question" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    fireEvent.click(await screen.findByRole("button", { name: t.composer.stop }))
    expect(composer()).toBeEnabled()
    fireEvent.change(composer(), { target: { value: "Editing my next question" } })
    fireEvent.change(composer(), { target: { value: edit } })
    await act(async () => finish(jsonResponse({ error: "not_found" }, 404)))
    await waitFor(() => expect(composer()).toBeEnabled())
    expect(statusReads).toBe(1)
    expect(composer()).toHaveValue(edit)
    expect(screen.queryByRole("button", { name: `${t.evidence.remove}: Menu` })).toBeNull()
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1)
  })

  it("waits for the exact saved chat after a rapid branch to All and back transition", async () => {
    const first = { ...conversationA, locationId: "loc-1" }
    const second = { ...conversationB, locationId: "loc-1" }
    const messages = [assistantMessage(1, "Second chat in Yik Yam", [], second)]
    installFetch(url => {
      if (url.includes("/messages")) return jsonResponse({ error: "conversation_busy" }, 409)
      if (url.includes(second.id)) return jsonResponse({ conversation: second, messages, hasMore: false })
      return jsonResponse({ conversations: [first, second] })
    })
    const props = baseProps({ locations, locationSlug: "yik-yam", conversations: [first, second], activeConversationId: first.id })
    const view = render(<StudioView {...props} />)
    switchTo("all")
    fireEvent.click(await screen.findByRole("button", { name: second.title }))
    await screen.findByText("Second chat in Yik Yam")
    expect(screen.getByRole("combobox", { name: t.context.location })).toHaveValue("yik-yam")
    fireEvent.change(composer(), { target: { value: "Unsent in the second chat" } })
    fireEvent.keyDown(composer(), { key: "Enter" })
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(0)
    expect(screen.getByRole("button", { name: t.composer.send })).toBeDisabled()
    view.rerender(<StudioView {...props} activeConversationId={second.id} initialMessages={messages} />)
    expect(composer()).toHaveValue("Unsent in the second chat")
    expect(screen.getByRole("button", { name: t.composer.send })).toBeEnabled()
  })

  it.each(["location", "rail"] as const)("blocks submit during delayed %s navigation until the server scope commits", async source => {
    installFetch(url => {
      if (url.includes("/messages")) return jsonResponse({ error: "conversation_busy" }, 409)
      if (url.includes(branch.id)) return jsonResponse({ conversation: branch, messages: [], hasMore: false })
      return jsonResponse({ conversations: [branch] })
    })
    const props = baseProps({ locations, conversations: [branch] })
    const view = render(<StudioView {...props} />)
    if (source === "rail") fireEvent.click(screen.getByRole("button", { name: branch.title }))
    else switchTo("tin-hau")
    await waitFor(() => expect(screen.getByRole("combobox", { name: t.context.location })).toHaveValue("tin-hau"))
    fireEvent.change(composer(), { target: { value: "Wait for Tin Hau" } })
    fireEvent.keyDown(composer(), { key: "Enter" })
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(0)
    expect(screen.getByRole("button", { name: t.composer.send })).toBeDisabled()
    for (const starter of within(screen.getByRole("list", { name: t.empty.eyebrow })).getAllByRole("button")) {
      expect(starter).toBeDisabled()
    }
    view.rerender(<StudioView {...props} locationSlug="tin-hau" activeConversationId={source === "rail" ? branch.id : null} />)
    expect(composer()).toHaveValue("Wait for Tin Hau")
    expect(screen.getByRole("button", { name: t.composer.send })).toBeEnabled()
  })

  it("does not let late history reopen archived controls", async () => {
    let finish!: (response: Response) => void
    installFetch((_url, init) => init.method === "PATCH"
      ? jsonResponse({ conversation: { ...conversationA, status: "archived" } })
      : new Promise<Response>(resolve => { finish = resolve }))
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id,
      initialMessages: [assistantMessage(2, "Recent answer")], initialHasMore: true })} />)
    fireEvent.click(screen.getByRole("button", { name: t.thread.loadEarlier }))
    fireEvent.click(screen.getByRole("button", { name: `${t.rail.archive}: ${conversationA.title}` }))
    await screen.findByText(t.notices.archived)
    await act(async () => finish(jsonResponse({ conversation: conversationA, messages: [userMessage(1, "Earlier question")], hasMore: false })))
    expect(composer()).toBeDisabled()
    expect(screen.queryByRole("button", { name: `${t.rail.rename}: ${conversationA.title}` })).toBeNull()
    expect(screen.getByText(t.notices.archived)).toBeInTheDocument()
  })

  it.each([false, true])("guards the workspace locale selector with a dirty draft (leave %s)", async leave => {
    const confirm = vi.fn(() => leave)
    vi.stubGlobal("confirm", confirm)
    render(<WorkspacePageFrame locale="en" workspace={{
      slug: WORKSPACE_SLUG, name: "Shop", avatarInitial: "S", conversationEnabled: true, demo: false,
      locations, defaultLocationSlug: "yik-yam", account: { name: "Member", email: "member@example.test", roleLabel: "Owner" },
      usage: { approvedDeliveries: 0, allowance: 3 }, unreadNotifications: 0,
    }}>
      <StudioView {...baseProps()} />
    </WorkspacePageFrame>)
    fireEvent.change(composer(), { target: { value: "Keep this question" } })
    fireEvent.keyDown(screen.getByRole("combobox", { name: copy.en.product.language }), { key: "繁" })
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce())
    if (leave) expect(push).toHaveBeenCalledWith(expect.stringMatching(/^\/zh-HK\/owner\//))
    else {
      expect(push).not.toHaveBeenCalled()
      expect(composer()).toHaveValue("Keep this question")
    }
  })

  it("guards the route out to scanning before a client-side departure", async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal("confirm", confirm)
    installFetch(() => jsonResponse({ jobId: "local-only" }))
    render(<StudioDraftProvider locale="en" workspaceSlug={WORKSPACE_SLUG}>
      <StudioView {...baseProps()} />
      <RescanButton locale="en" workspaceId={WORKSPACE_ID} workspaceSlug={WORKSPACE_SLUG} locationId="loc-1"
        market="hk" tier="paid" role="owner" consentPolicyVersion="test" />
    </StudioDraftProvider>)
    fireEvent.change(composer(), { target: { value: "Unsent question" } })
    fireEvent.click(screen.getByRole("button", { name: "Rescan" }))
    fireEvent.click(await screen.findByRole("button", { name: "I agree, rescan now" }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })

  it.each([1, 4])("undoes a cancelled history jump from entry 3 to %i without overwriting history", index => {
    const entry = { index: 3 }
    vi.stubGlobal("navigation", { currentEntry: entry })
    vi.stubGlobal("confirm", vi.fn(() => false))
    window.history.replaceState(null, "", `/en/owner/${WORKSPACE_SLUG}/conversation`)
    render(<StudioView {...baseProps()} />)
    fireEvent.change(composer(), { target: { value: "Keep this draft" } })
    const go = vi.spyOn(window.history, "go").mockImplementation(() => {})
    try {
      entry.index = index
      window.history.replaceState(null, "", "/en/owner/select-workspace")
      window.dispatchEvent(new PopStateEvent("popstate"))
      expect(go).toHaveBeenCalledWith(3 - index)
      expect(composer()).toHaveValue("Keep this draft")
    } finally {
      go.mockRestore()
    }
  })

  it("guards browser history traversal leaving the workspace without interrupting internal history", () => {
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.stubGlobal("confirm", confirm)
    const base = `/en/owner/${WORKSPACE_SLUG}`
    window.history.replaceState(null, "", base + "/conversation")
    render(<StudioView {...baseProps()} />)
    fireEvent.change(composer(), { target: { value: "Unsent question" } })
    const navigate = vi.fn()
    window.addEventListener("popstate", navigate)
    function traverse(path: string) {
      window.history.replaceState(null, "", path)
      window.dispatchEvent(new PopStateEvent("popstate"))
    }
    try {
      traverse(base + "/actions")
      expect(confirm).not.toHaveBeenCalled()
      expect(navigate).toHaveBeenCalledOnce()
      traverse("/en/owner/select-workspace")
      expect(confirm).toHaveBeenCalledOnce()
      expect(navigate).toHaveBeenCalledOnce()
      expect(window.location.pathname).toBe(base + "/actions")
      expect(composer()).toHaveValue("Unsent question")
      traverse("/zh-HK/owner/" + WORKSPACE_SLUG)
      expect(confirm).toHaveBeenCalledTimes(2)
      expect(navigate).toHaveBeenCalledTimes(2)
    } finally {
      window.removeEventListener("popstate", navigate)
    }
  })

  it("binds the header, evidence, task links, URL and submit to the selected chat's branch", async () => {
    const message = assistantMessage(1, "Tin Hau answer", [{ kind: "next_step", step: { kind: "open_actions" } }], branch)
    installFetch(url => {
      if (url.includes("/messages")) return sseResponse([
        { type: "user", message: userMessage(2, "Question for B", branch) },
        { type: "message", message: assistantMessage(3, "Answered in B", [], branch), conversation: branch },
        { type: "done" },
      ])
      if (url.includes("/documents?location_id=loc-2")) return jsonResponse({ versions: [{ id: "menu", title: "Tin Hau menu", truncated: false }] })
      if (url.includes("/search?location_id=loc-2")) return jsonResponse({ records: [] })
      if (url.includes(branch.id)) return jsonResponse({ conversation: branch, messages: [message], hasMore: false })
      return jsonResponse({ conversations: [branch] })
    })
    const props = baseProps({ locations, conversations: [conversationA, branch], activeConversationId: conversationA.id })
    const view = render(<StudioView {...props} />)
    fireEvent.click(screen.getByRole("button", { name: branch.title }))
    await screen.findByText("Tin Hau answer")
    expect(screen.getByRole("combobox", { name: t.context.location })).toHaveValue("tin-hau")
    expect(screen.getByRole("link", { name: t.message.openAction })).toHaveAttribute("href", `/en/owner/${WORKSPACE_SLUG}/actions?location=tin-hau`)
    expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({ chat: branch.id, location: "tin-hau" })
    expect(screen.queryByText("Reply to the waiting review")).toBeNull()
    view.rerender(<StudioView {...props} locationSlug="tin-hau" activeConversationId={branch.id} initialMessages={[message]}
      contextSummary={contextSummary({ locationName: "Tin Hau" })} />)
    expect(screen.getByRole("link", { name: "Reply to the waiting review" })).toHaveAttribute("href", expect.stringContaining("location=tin-hau"))
    fireEvent.click(screen.getByRole("button", { name: t.evidence.title }))
    fireEvent.click(await screen.findByRole("checkbox", { name: "Tin Hau menu" }))
    expect(fetchMock.mock.calls.some(([, init]) => init.method === "POST")).toBe(false)
    fireEvent.change(composer(), { target: { value: "Question for B" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByText("Answered in B")
    expect(messagesPostCall()).toMatchObject({ url: expect.stringContaining(branch.id), body: { locationId: "loc-2", documentVersionIds: ["menu"] } })
  })

  it("restores only this member’s unsent draft", async () => {
    let reads = 0
    installFetch(url => {
      if (url.includes("/documents?location_id=loc-1")) return jsonResponse({ versions: [{ id: "menu", title: ++reads === 1 ? "Menu" : "Current menu", truncated: false }] })
      if (url.includes("/search?location_id=loc-1")) return jsonResponse({ records: reads === 1
        ? [{ id: "old", approvedAt: "2026-01-01", brief: { en: { title: "Former brief" } } }] : [] })
      return jsonResponse({ conversations: [] })
    })
    const props = baseProps({ locations, locationSlug: "yik-yam" })
    const view = render(<StudioView {...props} />)
    fireEvent.change(composer(), { target: { value: "Unsent at A" } })
    fireEvent.click(screen.getByRole("button", { name: t.evidence.title }))
    fireEvent.click(await screen.findByRole("checkbox", { name: "Menu" }))
    fireEvent.click(screen.getByRole("checkbox", { name: "Former brief" }))
    switchTo("tin-hau")
    expect(composer()).toHaveValue("")
    fireEvent.change(composer(), { target: { value: "Unsent at B" } })
    switchTo("yik-yam")
    expect(composer()).toHaveValue("Unsent at A")
    expect(window.location.search).toContain("new=1")
    expect(window.location.search).not.toContain("Unsent")
    expect(screen.queryByText("Menu")).toBeNull()
    await screen.findByRole("button", { name: `${t.evidence.remove}: Current menu` })
    expect(screen.queryByText("Former brief")).toBeNull()
    view.rerender(<StudioView {...props} userId="user-2" />)
    expect(composer()).toHaveValue("")
    expect(screen.queryByText("Current menu")).toBeNull()
    view.rerender(<StudioView {...props} />)
    expect(composer()).toHaveValue("")
    expect(fetchMock.mock.calls.some(([, init]) => init.method === "POST")).toBe(false)
  })

  it("preserves both a saved conversation and the separate new slot, warning before reset or departure", async () => {
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.stubGlobal("confirm", confirm)
    installFetch(() => jsonResponse({ conversation: conversationA, messages: [], hasMore: false }))
    render(<StudioView {...baseProps({ conversations: [conversationA] })} />)
    const startNew = () => fireEvent.click(screen.getAllByRole("button", { name: t.header.newChat })[0])
    const select = () => fireEvent.click(within(screen.getByRole("navigation", { name: t.rail.listLabel })).getByRole("button", { name: conversationA.title }))
    fireEvent.change(composer(), { target: { value: "New draft" } })
    const departure = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(departure)
    expect(departure.defaultPrevented).toBe(true)
    select()
    await waitFor(() => expect(composer()).toHaveValue(""))
    fireEvent.change(composer(), { target: { value: "Saved chat draft" } })
    startNew()
    expect(composer()).toHaveValue("New draft")
    startNew()
    expect(composer()).toHaveValue("New draft")
    startNew()
    expect(composer()).toHaveValue("")
    select()
    await waitFor(() => expect(composer()).toHaveValue("Saved chat draft"))
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it("protects ten dirty slots until a named discard is confirmed", async () => {
    const shops = Array.from({ length: 11 }, (_, i) => ({ id: String(i), slug: `shop-${i}`, name: `Shop ${i}` }))
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
    vi.stubGlobal("confirm", confirm)
    installFetch(() => jsonResponse({ conversations: [] }))
    render(<StudioView {...baseProps({ locations: shops, locationSlug: shops[0].slug })} />)
    for (const shop of shops.slice(0, 10)) {
      switchTo(shop.slug)
      fireEvent.change(composer(), { target: { value: `draft ${shop.id}` } })
    }
    expect(confirm).not.toHaveBeenCalled()
    switchTo("shop-10")
    fireEvent.change(composer(), { target: { value: "eleventh" } })
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Shop 0"))
    expect(composer()).toHaveValue("")
    fireEvent.change(composer(), { target: { value: "eleventh" } })
    switchTo("shop-0")
    expect(composer()).toHaveValue("")
    switchTo("shop-1")
    expect(composer()).toHaveValue("draft 1")
    switchTo("shop-10")
    expect(composer()).toHaveValue("eleventh")
    await act(async () => {})
  })

  it("clears the thread, drafts and controls when the next history read loses access", async () => {
    installFetch(() => jsonResponse({ error: "not_found" }, 404))
    const props = baseProps({ conversations: [conversationA], activeConversationId: conversationA.id, initialHasMore: true,
      initialMessages: [assistantMessage(3, "Private history")] })
    render(<StudioView {...props} />)
    fireEvent.change(composer(), { target: { value: "Private draft" } })
    fireEvent.click(screen.getByRole("button", { name: t.thread.loadEarlier }))
    await screen.findByRole("alert")
    expect(screen.queryByText("Private history")).toBeNull()
    expect(screen.queryByDisplayValue("Private draft")).toBeNull()
    expect(screen.queryByRole("button", { name: conversationA.title })).toBeNull()
    expect(screen.queryByLabelText(t.composer.label)).toBeNull()
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true)
  })

  it("ignores a late detail when server navigation has replaced the scope", async () => {
    let release!: (response: Response) => void
    installFetch(() => new Promise<Response>(resolve => { release = resolve }))
    const view = render(<StudioView {...baseProps({ locations, conversations: [conversationA] })} />)
    fireEvent.click(within(screen.getByRole("navigation", { name: t.rail.listLabel })).getByRole("button", { name: conversationA.title }))
    view.rerender(<StudioView {...baseProps({ locations, locationSlug: "tin-hau", conversations: [branch],
      activeConversationId: branch.id, initialMessages: [assistantMessage(1, "Current thread", [], branch)] })} />)
    await act(async () => release(jsonResponse({ conversation: conversationA, messages: [assistantMessage(1, "Stale thread")], hasMore: false })))
    expect(screen.getByText("Current thread")).toBeInTheDocument()
    expect(screen.queryByText("Stale thread")).toBeNull()
  })

  it("keeps a draft across location-keyed navigation and warns on workspace departure", () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal("confirm", confirm)
    function workspace(slug: string) {
      return <StudioDraftProvider locale="en" workspaceSlug={WORKSPACE_SLUG}>
        <ConversationNavigationProvider key={slug}>
          <Link href="/en/owner/select-workspace">Switch workspace</Link>
          <StudioView {...baseProps({ locations, locationSlug: slug })} />
        </ConversationNavigationProvider>
      </StudioDraftProvider>
    }
    const view = render(workspace("yik-yam"))
    fireEvent.change(composer(), { target: { value: "Still in A" } })
    view.rerender(workspace("tin-hau"))
    expect(composer()).toHaveValue("")
    expect(fireEvent.click(screen.getByRole("link", { name: "Switch workspace" }))).toBe(false)
    expect(confirm).toHaveBeenCalledOnce()
    view.rerender(workspace("yik-yam"))
    expect(composer()).toHaveValue("Still in A")
  })

  it("does not offer rail edits or version changes for archived history", () => {
    const archived = { ...conversationA, status: "archived" as const }
    render(<StudioView {...baseProps({ conversations: [archived], activeConversationId: archived.id,
      initialMessages: [assistantMessage(2, "Archived", [artifactPart])] })} />)
    expect(screen.queryByRole("button", { name: `${t.rail.rename}: ${archived.title}` })).toBeNull()
    expect(screen.queryByRole("button", { name: t.message.saveVersion })).toBeNull()
    expect(composer()).toBeDisabled()
  })

  it.each(["evidence", "sharing"] as const)("clears the editor when the %s read reports lost access", async source => {
    installFetch(() => jsonResponse({ error: "forbidden" }, 403))
    render(<StudioView {...baseProps({ locations, locationSlug: "tin-hau", conversations: [branch], activeConversationId: branch.id,
      initialMessages: [assistantMessage(2, "Private answer", [], branch)] })} />)
    fireEvent.change(composer(), { target: { value: "Private text" } })
    if (source === "sharing") {
      fireEvent.click(screen.getByLabelText(t.header.more))
      fireEvent.click(screen.getByRole("button", { name: t.share.action }))
    } else fireEvent.click(screen.getByRole("button", { name: t.evidence.title }))
    await screen.findByRole("alert")
    expect(screen.queryByText("Private answer")).toBeNull()
    expect(screen.queryByLabelText(t.composer.label)).toBeNull()
  })

  it("loads the selected conversation, keeps the old one in the rail and syncs ?chat=", async () => {
    const older = userMessage(1, "What changed since the last scan?", conversationB)
    installFetch((url, init) => {
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationB.id}`)) {
        return jsonResponse({ conversation: conversationB, messages: [older], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({
      conversations: [conversationA, conversationB],
      activeConversationId: conversationA.id,
      initialMessages: [assistantMessage(1, "First answer.")],
    })} />)
    fireEvent.click(screen.getByRole("button", { name: conversationB.title }))
    await waitFor(() => expect(screen.getByText("What changed since the last scan?")).toBeInTheDocument())
    expect(screen.queryByText("First answer.")).not.toBeInTheDocument()
    expect(window.location.search).toContain(`chat=${conversationB.id}`)
    expect(screen.getByRole("button", { name: conversationA.title })).toBeInTheDocument()
  })

  it("renders the streaming stages, the optimistic turn and then the persisted answer", async () => {
    const stream = controlledSse()
    installFetch((url) => {
      if (url.includes("/messages")) return stream.response
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "What should I do first?" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(t.status.reading))
    // Optimistic: the owner's words are already in the thread, the composer cleared.
    expect(within(screen.getByRole("log")).getByText("What should I do first?")).toBeInTheDocument()
    expect(composer().value).toBe("")
    await act(async () => stream.push({ type: "status", stage: "thinking" }))
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(t.status.thinking))
    await act(async () => stream.push({ type: "user", message: userMessage(1, "What should I do first?") }))
    await act(async () => stream.push({ type: "delta", text: "Start with " }))
    await waitFor(() => expect(screen.getByText(/Start with/)).toBeInTheDocument())
    const answer = assistantMessage(2, "Start with the unanswered reviews.")
    await act(async () => stream.push({ type: "message", message: answer, conversation: conversationA }))
    await act(async () => stream.push({ type: "done" }))
    await waitFor(() => expect(screen.getByText("Start with the unanswered reviews.")).toBeInTheDocument())
    expect(screen.queryByText(t.status.reading)).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: t.composer.send })).toBeInTheDocument()
  })
})

describe("StudioView ??inline work", () => {
  it("renders the draft artifact, saves it as a version via the existing route and offers review, never approve/export", async () => {
    const artifactMessage = assistantMessage(2, "Here is a draft reply.", [evidencePart, artifactPart])
    const stream = controlledSse()
    installFetch((url, init) => {
      if (url.endsWith(`/api/actions/${ACTION_ID}/versions`) && init.method === "POST") {
        return jsonResponse({ versionId: VERSION_ID, versionNo: 1 }, 201)
      }
      if (url.includes("/messages")) return stream.response
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "Draft a review reply" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await waitFor(() => expect(screen.getByRole("button", { name: t.composer.stop })).toBeInTheDocument())
    await act(async () => stream.push({ type: "user", message: userMessage(1, "Draft a review reply") }))
    await act(async () => stream.push({ type: "message", message: artifactMessage, conversation: conversationA }))
    await act(async () => stream.push({ type: "done" }))
    await waitFor(() => expect(screen.getByText(t.message.artifactReady)).toBeInTheDocument())
    expect(screen.getByText("Review reply draft")).toBeInTheDocument()
    expect(screen.getByText("Thank you for your review. We appreciate your feedback.")).toBeInTheDocument()
    expect(screen.getByText("Uses the confirmed brand voice")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: t.message.saveVersion }))
    const save = await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith(`/api/actions/${ACTION_ID}/versions`))
      expect(call).toBeDefined()
      return call!
    })
    expect(JSON.parse(String((save[1] as RequestInit).body))).toEqual({ assistant_run_id: "run-1" })
    const review = await screen.findByRole("link", { name: t.message.reviewVersion })
    expect(review.getAttribute("href")).toContain(`/actions/${ACTION_ID}?version=${VERSION_ID}`)
    expect(review.getAttribute("href")).toContain("from=studio")
    expect(new URL(review.getAttribute("href")!, "https://example.test").searchParams.get("chat")).toBe(conversationA.id)
    expect(screen.getByText(t.message.versionSaved)).toBeInTheDocument()

    for (const pattern of [/approve/i, /publish/i]) {
      expect(screen.queryByRole("button", { name: pattern })).toBeNull()
      expect(screen.queryByRole("link", { name: pattern })).toBeNull()
    }
    // The only export on the surface is the read-only transcript download.
    expect(screen.getByRole("button", { name: t.transcript.export })).toBeInTheDocument()
  })

  it.each(["yik-yam", "all"])("uses the selected conversation rather than the initial conversation in a saved draft review link (%s)", async locationSlug => {
    const locationId = locationSlug === "all" ? null : "loc-1"
    const selected = { ...conversationB, locationId }
    const olderDraft = assistantMessage(2, "Draft from the older discussion.", [artifactPart], conversationB)
    installFetch((url, init) => {
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationB.id}`)) {
        return jsonResponse({ conversation: selected, messages: [olderDraft], hasMore: false })
      }
      if (url.endsWith(`/api/actions/${ACTION_ID}/versions`) && init.method === "POST") {
        return jsonResponse({ versionId: VERSION_ID, versionNo: 1 }, 201)
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({
      conversations: [{ ...conversationA, locationId }, selected],
      activeConversationId: conversationA.id,
      locationSlug,
    })} />)
    fireEvent.click(screen.getByRole("button", { name: conversationB.title }))
    await screen.findByText("Draft from the older discussion.")
    fireEvent.click(screen.getByRole("button", { name: t.message.saveVersion }))
    const review = await screen.findByRole("link", { name: t.message.reviewVersion })
    const url = new URL(review.getAttribute("href")!, "https://example.test")
    expect(url.pathname).toBe(`/en/owner/${WORKSPACE_SLUG}/actions/${ACTION_ID}`)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      version: VERSION_ID,
      from: "studio",
      chat: conversationB.id,
      location: locationSlug,
    })
  })

  it("renders the Studio carousel outline next to the caption with the planning note", () => {
    const carouselPart = {
      ...artifactPart,
      carousel: [{ heading: "Slide one", detail: "Confirmed fact" }],
    } as StudioMessage["parts"][number]
    const carouselMessage = assistantMessage(1, "Draft ready.", [carouselPart])
    installFetch(() => jsonResponse({ error: "unavailable" }, 500))
    render(<StudioView {...baseProps({
      conversations: [conversationA],
      activeConversationId: conversationA.id,
      initialMessages: [carouselMessage],
    })} />)
    expect(screen.getByText(t.message.carousel)).toBeInTheDocument()
    expect(screen.getByText("Slide one")).toBeInTheDocument()
    expect(screen.getByText("Confirmed fact")).toBeInTheDocument()
    expect(screen.getByText(t.message.carouselPlanOnly)).toBeInTheDocument()
    expect(screen.getByText(artifactPart.kind === "artifact" ? artifactPart.body : "")).toBeInTheDocument()
  })

  it("gives a viewer the answer and the role boundary without a save control", () => {
    const artifactMessage = assistantMessage(1, "Here is a draft reply.", [artifactPart])
    installFetch(() => jsonResponse({ error: "unavailable" }, 500))
    render(<StudioView {...baseProps({
      role: "viewer",
      conversations: [conversationA],
      activeConversationId: conversationA.id,
      initialMessages: [artifactMessage],
    })} />)
    expect(screen.getAllByText(t.notices.viewer).length).toBeGreaterThan(0)
    expect(screen.queryByRole("button", { name: t.message.saveVersion })).toBeNull()
    expect(screen.getByRole("link", { name: t.message.openAction })).toBeInTheDocument()
  })
})

describe("StudioView ??honest failures", () => {
  it("keeps the text, shows a localized banner and retries the same turn", async () => {
    const answer = assistantMessage(2, "Start with the unanswered reviews.")
    let messagePosts = 0
    installFetch((url) => {
      if (url.includes("/messages")) {
        messagePosts += 1
        if (messagePosts === 1) return jsonResponse({ error: "rate_limited" }, 429)
        return sseResponse([
          { type: "user", message: userMessage(1, "What should I do first?") },
          { type: "message", message: answer, conversation: conversationA },
          { type: "done" },
        ])
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "What should I do first?" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    const banner = await screen.findByRole("alert")
    expect(banner).toHaveTextContent(t.errors.rate_limited)
    // Nothing was written, so the owner's text is handed back, not lost.
    expect(composer().value).toBe("What should I do first?")
    fireEvent.click(screen.getByRole("button", { name: t.message.retry }))
    await waitFor(() => expect(screen.getByText("Start with the unanswered reviews.")).toBeInTheDocument())
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("keeps a saved provider warning actionable without losing a separate unsent draft", async () => {
    const bodies: Array<{ text: string }> = []
    let stored: StudioMessage[] = []
    installFetch((url, init) => {
      if (url.includes("/messages") && init.method === "POST") {
        const body = JSON.parse(String(init.body)) as { text: string }
        bodies.push(body)
        if (bodies.length === 1) {
          const question = userMessage(1, body.text)
          const warning = assistantMessage(2, t.notices.failed, [{
            kind: "warning", code: "ai_rate_limited", text: t.errors.ai_rate_limited,
          }])
          stored = [question, warning]
          return sseResponse([
            { type: "user", message: question },
            { type: "message", message: warning, conversation: conversationA },
          ])
        }
        const question = userMessage(3, body.text)
        const answer = assistantMessage(4, "Retried answer.")
        stored = [...stored, question, answer]
        return sseResponse([
          { type: "user", message: question },
          { type: "message", message: answer, conversation: conversationA },
          { type: "done" },
        ])
      }
      if (init.method === "GET") return jsonResponse({ conversation: conversationA, messages: stored, hasMore: false })
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "Original question" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    const retry = await screen.findByRole("button", { name: t.message.retry })
    expect(screen.getAllByText(t.errors.ai_rate_limited).length).toBeGreaterThan(0)
    fireEvent.change(composer(), { target: { value: "Keep this separate draft" } })
    fireEvent.click(retry)
    await screen.findByText("Retried answer.")
    expect(bodies.map(body => body.text)).toEqual(["Original question", "Original question"])
    expect(composer()).toHaveValue("Keep this separate draft")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("does not offer a retry button when another turn is still running", async () => {
    installFetch((url, init) => {
      if (url.includes("/messages") && init.method === "POST") return jsonResponse({ error: "conversation_busy" }, 409)
      if (init.method === "GET") return jsonResponse({ conversation: conversationA, messages: [], hasMore: false })
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "Second question" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    const banner = await screen.findByRole("alert")
    expect(banner).toHaveTextContent(t.errors.conversation_busy)
    expect(composer().value).toBe("Second question")
    expect(screen.queryByRole("button", { name: t.message.retry })).not.toBeInTheDocument()
  })

  it("stops a running turn without inventing an answer", async () => {
    const stream = controlledSse()
    let requestSignal: AbortSignal | null = null
    let cancelBody: Record<string, unknown> | null = null
    installFetch((url, init) => {
      if (url.endsWith("/messages/cancel")) {
        cancelBody = JSON.parse(String(init.body)) as Record<string, unknown>
        return jsonResponse({ status: "ended" })
      }
      if (url.includes("/messages")) {
        requestSignal = init.signal ?? null
        init.signal?.addEventListener("abort", () => stream.failAbort())
        return stream.response
      }
      if (init.method === "GET") return jsonResponse({ conversation: conversationA, messages: [], hasMore: false })
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "What should I do first?" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await waitFor(() => expect(screen.getByRole("button", { name: t.composer.stop })).toBeInTheDocument())
    fireEvent.click(screen.getByRole("button", { name: t.composer.stop }))
    await waitFor(() => expect(requestSignal?.aborted).toBe(true))
    await waitFor(() => expect(screen.getByRole("button", { name: t.composer.send })).toBeInTheDocument())
    expect(screen.queryByRole("button", { name: t.composer.stop })).not.toBeInTheDocument()
    // The server was asked to stop exactly this turn, by the id the send carried.
    const sent = messagesPostCall().body
    expect(sent.turnId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(cancelBody).toEqual({ workspaceId: WORKSPACE_ID, turnId: sent.turnId })
    // Reconciliation proved the turn was not stored, so the text is back.
    await waitFor(() => expect(composer().value).toBe("What should I do first?"))
    expect(await screen.findByText(t.message.stoppedNotSaved)).toBeInTheDocument()
    expect(screen.queryByText(t.message.stoppedPending)).toBeNull()
  })

  it("shows the stored stopped notice once the server confirms the turn ended", async () => {
    const stream = controlledSse()
    const cancelled = vi.fn()
    installFetch((url, init) => {
      if (url.endsWith("/messages/cancel")) {
        cancelled()
        return jsonResponse({ status: "ended" })
      }
      if (init.method === "POST" && url.includes("/messages")) {
        init.signal?.addEventListener("abort", () => stream.failAbort())
        stream.push({ type: "user", message: userMessage(1, "Explain coverage") })
        stream.push({ type: "delta", text: "Partial words that must not stay" })
        return stream.response
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        return jsonResponse({ conversation: conversationA, messages: [userMessage(1, "Explain coverage"), assistantMessage(2, t.notices.stopped)], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "Explain coverage" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByText("Partial words that must not stay")
    fireEvent.click(screen.getByRole("button", { name: t.composer.stop }))
    await screen.findByText(t.notices.stopped)
    expect(cancelled).toHaveBeenCalledTimes(1)
    expect(screen.queryByText("Partial words that must not stay")).toBeNull()
    expect(screen.queryByText(t.message.stoppedPending)).toBeNull()
    expect(screen.queryByText(t.message.stopping)).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("says the reply is stopping while a signalled turn closes, then shows its notice", async () => {
    const stream = controlledSse()
    let reads = 0
    installFetch((url, init) => {
      if (url.endsWith("/messages/cancel")) return jsonResponse({ status: "pending" }, 202)
      if (init.method === "POST" && url.includes("/messages")) {
        init.signal?.addEventListener("abort", () => stream.failAbort())
        stream.push({ type: "user", message: userMessage(1, "Explain coverage") })
        return stream.response
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        reads += 1
        return jsonResponse({ conversation: conversationA, messages: [userMessage(1, "Explain coverage"), ...(reads > 1 ? [assistantMessage(2, t.notices.stopped)] : [])], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "Explain coverage" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByRole("button", { name: t.composer.stop })
    fireEvent.click(screen.getByRole("button", { name: t.composer.stop }))
    const notice = await screen.findByText(t.message.stopping)
    expect(notice.closest('[role="status"]')).not.toBeNull()
    expect(screen.queryByText(t.message.stoppedPending)).toBeNull()
    await screen.findByText(t.notices.stopped, {}, { timeout: 4000 })
    expect(screen.queryByText(t.message.stopping)).toBeNull()
  })

  it("delivers a Stop pressed before the turn is listening once the headers arrive", async () => {
    const stream = controlledSse()
    let accept!: () => void
    let requestSignal: AbortSignal | null = null
    const cancelled = vi.fn()
    installFetch((url, init) => {
      if (url.endsWith("/messages/cancel")) {
        cancelled()
        return jsonResponse({ status: "ended" })
      }
      if (init.method === "POST" && url.includes("/messages")) {
        requestSignal = init.signal ?? null
        init.signal?.addEventListener("abort", () => stream.failAbort())
        return new Promise<Response>(resolve => { accept = () => resolve(stream.response) })
      }
      if (init.method === "GET") return jsonResponse({ conversation: conversationA, messages: [], hasMore: false })
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "Explain coverage" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByRole("button", { name: t.composer.stop })
    fireEvent.click(screen.getByRole("button", { name: t.composer.stop }))
    // The reply stops for the owner at once, but the request stays open until
    // the server says the turn is listening; a cancel sent earlier could be lost.
    expect(await screen.findByText(t.message.stopping)).toBeInTheDocument()
    expect((requestSignal as AbortSignal | null)?.aborted).toBe(false)
    expect(cancelled).not.toHaveBeenCalled()
    await act(async () => { accept() })
    await waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(requestSignal?.aborted).toBe(true))
    await waitFor(() => expect(composer().value).toBe("Explain coverage"))
  })

  it("falls back to 'may still finish' when the stop cannot be delivered, then shows the reply without a reload", async () => {
    const stream = controlledSse()
    let reads = 0
    installFetch((url, init) => {
      if (url.endsWith("/messages/cancel")) return jsonResponse({ error: "unavailable" }, 503)
      if (init.method === "POST" && url.includes("/messages")) {
        init.signal?.addEventListener("abort", () => stream.failAbort())
        stream.push({ type: "user", message: userMessage(1, "Explain coverage") })
        return stream.response
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        reads += 1
        // The server keeps the durable turn: the reply is saved after the stop.
        return jsonResponse({ conversation: conversationA, messages: [userMessage(1, "Explain coverage"), ...(reads > 1 ? [assistantMessage(2, "Finished after the stop.")] : [])], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "Explain coverage" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByRole("button", { name: t.composer.stop })
    fireEvent.click(screen.getByRole("button", { name: t.composer.stop }))
    // A neutral status, not an error alert.
    const notice = await screen.findByText(t.message.stoppedPending)
    expect(notice.closest('[role="status"]')).not.toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
    // The owner can keep typing while the background re-check runs.
    fireEvent.change(composer(), { target: { value: "Next question" } })
    await screen.findByText("Finished after the stop.", {}, { timeout: 4000 })
    expect(screen.queryByText(t.message.stoppedPending)).toBeNull()
    expect(composer()).not.toBeDisabled()
    expect(composer().value).toBe("Next question")
  })
})

describe("StudioView scope and failure handling", () => {
  it.each(["ai_paused", "ai_unavailable"] as const)("restores the question after a pre-stream %s refusal", async code => {
    installFetch(() => jsonResponse({ error: code }, 503))
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "Plan a lunch promotion" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    expect(await screen.findByRole("alert")).toHaveTextContent(t.errors[code])
    expect(screen.queryByRole("button", { name: t.message.checkResponse })).not.toBeInTheDocument()
    expect(composer()).toHaveValue("Plan a lunch promotion")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("retries a failed create with the corrected question and respects composer limits", async () => {
    let creates = 0
    const posted: string[] = []
    installFetch((url, init) => {
      if (url.includes("/messages")) {
        const { text } = JSON.parse(String(init.body))
        posted.push(text)
        return sseResponse([{ type: "user", message: userMessage(1, text) }, { type: "message", conversation: conversationA, message: assistantMessage(2, "Saved answer") }, { type: "done" }])
      }
      return ++creates === 1 ? jsonResponse({ error: "unavailable" }, 503) : jsonResponse({ conversation: conversationA }, 201)
    })
    render(<StudioView {...baseProps()} />)
    fireEvent.change(composer(), { target: { value: "Original question" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    const retry = await screen.findByRole("button", { name: t.message.retry })
    for (const value of ["", "x".repeat(STUDIO_MESSAGE_MAX + 1)]) {
      fireEvent.change(composer(), { target: { value } })
      expect(retry).toBeDisabled()
      fireEvent.click(retry)
      expect(creates).toBe(1)
    }
    fireEvent.change(composer(), { target: { value: "Corrected question" } })
    fireEvent.click(retry)
    await screen.findByText("Saved answer")
    expect(posted).toEqual(["Corrected question"])
  })

  it("keeps the original title and recency when the first turn is refused", async () => {
    installFetch(() => jsonResponse({ error: "ai_paused" }, 503))
    render(<StudioView {...baseProps({ conversations: [{ ...conversationA, title: "" }], activeConversationId: conversationA.id })} />)
    const row = within(screen.getByRole("navigation", { name: t.rail.listLabel })).getByRole("button", { name: t.rail.untitled })
    const group = row.closest("section")!.querySelector("h3")!.textContent
    fireEvent.change(composer(), { target: { value: "Unsent campaign idea" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByRole("alert")
    const savedRow = within(screen.getByRole("navigation", { name: t.rail.listLabel })).getByRole("button", { name: t.rail.untitled })
    expect(savedRow.closest("section")!.querySelector("h3")!.textContent).toBe(group)
    expect(screen.queryByRole("button", { name: "Unsent campaign idea" })).not.toBeInTheDocument()
  })

  it.each([true, false])("isolates export errors when navigation precedes completion (%s)", async pending => {
    let finish!: (response: Response) => void
    installFetch(() => new Promise(resolve => { finish = resolve }))
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.click(screen.getByText(t.transcript.export))
    const failExport = () => act(async () => finish(jsonResponse({ error: "unavailable" }, 503)))
    if (!pending) {
      await failExport()
      expect(screen.getByText(t.transcript.failed)).toBeVisible()
    }
    fireEvent.click(screen.getAllByRole("button", { name: t.header.newChat })[0])
    if (pending) await failExport()
    expect(screen.getByText(t.empty.title)).toBeInTheDocument()
    expect(screen.queryByText(t.transcript.failed)).not.toBeInTheDocument()
  })

  it("offers workspace-wide conversations when entering through a branch link", async () => {
    installFetch(() => jsonResponse({ conversations: [conversationB] }))
    render(<StudioView {...baseProps({ locationSlug: "yik-yam" })} />)
    const picker = screen.getByRole("combobox", { name: t.context.location })
    expect(within(picker).getByRole("option", { name: "Kam Man House" })).toHaveValue("all")
    fireEvent.change(picker, { target: { value: "all" } })
    await screen.findByRole("button", { name: conversationB.title })
    expect(new URL(fetchMock.mock.calls[0][0], window.location.href).searchParams.has("locationId")).toBe(false)
    expect(new URL(window.location.href).searchParams.get("new")).toBe("1")
    fetchMock.mockResolvedValueOnce(jsonResponse({ conversation: conversationB, messages: [], hasMore: false }))
    fireEvent.click(screen.getByRole("button", { name: conversationB.title }))
    await waitFor(() => expect(new URL(window.location.href).searchParams.get("chat")).toBe(conversationB.id))
    expect(new URL(window.location.href).searchParams.has("new")).toBe(false)
  })

  it("adds imported conversations to the current sidebar immediately", async () => {
    const scope = { userId: "user-1", workspaceId: WORKSPACE_ID, locationId: "all" }
    const title = "Supplier renewal"
    const createdAt = "2026-11-13T00:00:00Z"
    writeConversationThreads(localStorage, scope, [{ id: "old-note", title, notes: [title], actionIds: [], createdAt, updatedAt: createdAt }])
    try {
      installFetch(() => jsonResponse({ conversations: [{ ...conversationA, title }], messageCount: 1 }, 201))
      render(<StudioView {...baseProps()} />)
      fireEvent.click(await screen.findByRole("button", { name: "Bring notes into Kinnso" }))
      expect(await screen.findByRole("button", { name: title })).toBeVisible()
      expect(screen.queryByText(t.rail.emptyTitle)).not.toBeInTheDocument()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      localStorage.clear()
    }
  })

  it.each([503, 200])("clears the previous rail and retries a failed or malformed branch list (HTTP %s)", async status => {
    installFetch(() => jsonResponse({ error: "unavailable" }, status))
    render(<StudioView {...baseProps({ conversations: [{ ...conversationA, title: "Previous branch discussion" }] })} />)
    fireEvent.change(screen.getByRole("combobox", { name: t.context.location }), { target: { value: "yik-yam" } })
    await screen.findByText(t.rail.loadFailed)
    expect(screen.queryByRole("button", { name: "Previous branch discussion" })).not.toBeInTheDocument()
    fetchMock.mockResolvedValueOnce(jsonResponse({ conversations: [conversationB] }))
    fireEvent.click(screen.getByRole("button", { name: t.message.retry }))
    await screen.findByRole("button", { name: conversationB.title })
    expect(screen.queryByText(t.rail.loadFailed)).not.toBeInTheDocument()
  })

  it("shows unavailable context without reporting zero drafts", () => {
    render(<StudioView {...baseProps({ contextSummary: null })} />)
    fireEvent.click(screen.getByRole("button", { name: t.header.context }))
    expect(screen.getByText(t.context.unavailable)).toBeVisible()
    expect(screen.queryByText(t.context.waitingReview)).not.toBeInTheDocument()
  })

  it("starts a new chat without the previous chat's selected documents", async () => {
    const scopedConversationA = { ...conversationA, locationId: "loc-1" }
    installFetch((url, init) => {
      if (url.includes("/documents")) return jsonResponse({ versions: [{ id: "menu", title: "Branch menu", truncated: false }] })
      if (init.method === "POST" && url.endsWith("/conversations")) return jsonResponse({ conversation: conversationB }, 201)
      if (url.includes("/messages")) return jsonResponse({ error: "ai_paused" }, 503)
      return jsonResponse({ records: [] })
    })
    render(<StudioView {...baseProps({ locationSlug: "yik-yam", conversations: [scopedConversationA], activeConversationId: scopedConversationA.id })} />)
    fireEvent.click(screen.getByRole("button", { name: t.evidence.title }))
    fireEvent.click(await screen.findByRole("checkbox", { name: "Branch menu" }))
    expect(screen.getByRole("button", { name: `${t.evidence.remove}: Branch menu` })).toBeVisible()
    fireEvent.click(screen.getAllByRole("button", { name: t.header.newChat })[0])
    expect(screen.queryByRole("button", { name: `${t.evidence.remove}: Branch menu` })).not.toBeInTheDocument()
    fireEvent.change(composer(), { target: { value: "Fresh question" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    expect((await screen.findAllByText(t.errors.ai_paused)).length).toBeGreaterThan(0)
    expect(messagesPostCall().body).not.toHaveProperty("documentVersionIds")
  })
})

describe("StudioView recovery operations", () => {
  it.each(["en", "zh-HK", "zh-TW"] as const)("checks an unfinished response without resending (%s)", async locale => {
    const copy = studioText(locale)
    let posts = 0
    let reads = 0
    installFetch((url, init) => {
      if (init.method === "POST" && url.includes("/messages")) {
        posts += 1
        return sseResponse([{ type: "user", message: userMessage(1, "Saved pending question") }])
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        reads += 1
        return jsonResponse({ conversation: conversationA, messages: [userMessage(1, "Saved pending question"), ...(reads > 1 ? [assistantMessage(2, "The delayed answer arrived.")] : [])], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ locale, conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(screen.getByLabelText(copy.composer.label), { target: { value: "Saved pending question" } })
    fireEvent.click(screen.getByRole("button", { name: copy.composer.send }))
    const check = await screen.findByRole("button", { name: copy.message.checkResponse })
    expect(screen.getByText(copy.message.responsePending)).toBeInTheDocument()
    fireEvent.click(check)
    await screen.findByText("The delayed answer arrived.")
    expect(posts).toBe(1)
    expect(reads).toBe(2)
    expect(screen.queryByRole("button", { name: copy.message.checkResponse })).not.toBeInTheDocument()
  })

  it.each(["selection", "history"] as const)("retries a failed %s read with its original target", async operation => {
    const reads: string[] = []
    installFetch((url, init) => {
      if (init.method === "GET" && url.includes("/api/studio/conversations/")) {
        reads.push(url)
        if (reads.length === 1) return jsonResponse({ error: "unavailable" }, 503)
        const conversation = operation === "selection" ? conversationB : conversationA
        return jsonResponse({ conversation, messages: [assistantMessage(1, "Recovered earlier discussion.", [], conversation)], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA, conversationB], activeConversationId: conversationA.id, initialMessages: [assistantMessage(4, "Current latest message.")], initialHasMore: true })} />)
    fireEvent.click(screen.getByRole("button", { name: operation === "selection" ? conversationB.title : t.thread.loadEarlier }))
    fireEvent.click(await screen.findByRole("button", { name: t.message.retry }))
    await screen.findByText("Recovered earlier discussion.")
    expect(reads).toHaveLength(2)
    expect(reads[1]).toBe(reads[0])
    expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit).method === "GET")).toBe(true)
  })

  it("keeps an unacknowledged turn ambiguous and never posts it twice", async () => {
    let posts = 0
    let reads = 0
    installFetch((url, init) => {
      if (init.method === "POST" && url.includes("/messages")) {
        posts += 1
        return Promise.reject(new TypeError("Connection lost after commit"))
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        reads += 1
        return jsonResponse({ conversation: conversationA, messages: [userMessage(1, "Saved question"), assistantMessage(2, "Already persisted answer.")], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "Saved question" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    const alert = await screen.findByRole("alert")
    // The text is in history, but without an acknowledgement id this might be a
    // different tab's identical turn: keep the draft and do not claim success.
    expect(alert).toHaveTextContent(t.message.ambiguousRecovery)
    expect(composer()).toHaveValue("Saved question")
    expect(screen.getByText("Already persisted answer.")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: t.message.checkResponse }))
    await waitFor(() => expect(reads).toBe(2))
    expect(posts).toBe(1)
    expect(alert).toHaveTextContent(t.message.ambiguousRecovery)
    expect(composer()).toHaveValue("Saved question")
  })

  it("does not accept a teammate's same-text turn as a lost acknowledgement", async () => {
    let posts = 0
    const teammateTurn = userMessage(2, "Which supplier should I call?")
    const teammateAnswer = assistantMessage(3, "The teammate's answer.")
    installFetch((url, init) => {
      if (init.method === "POST" && url.includes("/messages")) {
        posts += 1
        return Promise.reject(new TypeError("Connection lost before acknowledgement"))
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        return jsonResponse({ conversation: conversationA, messages: [teammateTurn, teammateAnswer], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: teammateTurn.content } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    const alert = await screen.findByRole("alert")
    // Same text, different author: recovery must neither claim success nor
    // clear the owner's text based on the teammate's persisted turn.
    expect(alert).toHaveTextContent(t.message.ambiguousRecovery)
    expect(alert).not.toHaveTextContent(t.message.responsePending)
    expect(composer()).toHaveValue(teammateTurn.content)
    expect(screen.getByRole("button", { name: t.message.checkResponse })).toBeInTheDocument()
    expect(screen.getByText(teammateAnswer.content)).toBeInTheDocument()
    expect(posts).toBe(1)
  })

  it("bridges intervening teammate turns after a normally successful stream", async () => {
    const existing = assistantMessage(1, "Previously loaded answer")
    const question = userMessage(4, "Gap question")
    const answer = assistantMessage(5, "Gap answer")
    const interveningQuestion = userMessage(2, "Teammate question")
    const interveningAnswer = assistantMessage(3, "Teammate answer")
    let reads = 0
    installFetch((url, init) => {
      if (init.method === "POST" && url.includes("/messages")) {
        return sseResponse([
          { type: "user", message: question },
          { type: "message", message: answer, conversation: conversationA },
          { type: "done" },
        ])
      }
      if (init.method === "GET" && url.includes(`/api/studio/conversations/${conversationA.id}`)) {
        reads += 1
        if (url.includes("beforeSeq=4")) return jsonResponse({ conversation: conversationA, messages: [interveningQuestion, interveningAnswer], hasMore: false })
        return jsonResponse({ conversation: conversationA, messages: [question, answer], hasMore: true })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id, initialMessages: [existing] })} />)
    fireEvent.change(composer(), { target: { value: question.content } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByText(interveningAnswer.content)
    expect(screen.getByText(interveningQuestion.content)).toBeInTheDocument()
    expect(screen.getByText(answer.content)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: t.message.checkResponse })).toBeNull()
    expect(screen.queryByRole("button", { name: t.thread.loadEarlier })).toBeNull()
    expect(composer()).toHaveValue("")
    expect(reads).toBe(2)
  })

  it("treats a same-account turn from another tab as ambiguous, not as an acknowledgement", async () => {
    let posts = 0
    const otherTabTurn = userMessage(2, "Which supplier should I call?")
    installFetch((url, init) => {
      if (init.method === "POST" && url.includes("/messages")) {
        posts += 1
        return Promise.reject(new TypeError("Connection lost before acknowledgement"))
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        return jsonResponse({ conversation: conversationA, messages: [otherTabTurn, assistantMessage(3, "Answer from the other tab.")], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: otherTabTurn.content } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent(t.message.ambiguousRecovery)
    expect(composer()).toHaveValue(otherTabTurn.content)
    expect(screen.getByRole("button", { name: t.message.checkResponse })).toBeInTheDocument()
    expect(posts).toBe(1)
    // Checking again must not fall back to posting a duplicate.
    fireEvent.click(screen.getByRole("button", { name: t.message.checkResponse }))
    await screen.findByText("Answer from the other tab.")
    expect(posts).toBe(1)
    expect(composer()).toHaveValue(otherTabTurn.content)
  })

  it("retries a failed intervening-history read on the next successful send", async () => {
    const existing = assistantMessage(1, "Previously loaded answer")
    const firstQuestion = userMessage(4, "First question")
    const firstAnswer = assistantMessage(5, "First answer")
    const secondQuestion = userMessage(7, "Second question")
    const secondAnswer = assistantMessage(8, "Second answer")
    const missingQuestion = userMessage(2, "Missing teammate question")
    const missingAnswer = assistantMessage(3, "Missing teammate answer")
    let reads = 0
    installFetch((url, init) => {
      if (init.method === "POST" && url.includes("/messages")) {
        const body = JSON.parse(String(init.body ?? "{}")) as { text?: string }
        return body.text === secondQuestion.content
          ? sseResponse([
              { type: "user", message: secondQuestion },
              { type: "message", message: secondAnswer, conversation: conversationA },
              { type: "done" },
            ])
          : sseResponse([
              { type: "user", message: firstQuestion },
              { type: "message", message: firstAnswer, conversation: conversationA },
              { type: "done" },
            ])
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        reads += 1
        // The first turn's bridge fails silently and must not be forgotten.
        if (reads === 1) return jsonResponse({ error: "unavailable" }, 503)
        return jsonResponse({
          conversation: conversationA,
          messages: [missingQuestion, missingAnswer, firstQuestion, firstAnswer, secondQuestion, secondAnswer],
          hasMore: false,
        })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id, initialMessages: [existing] })} />)
    fireEvent.change(composer(), { target: { value: firstQuestion.content } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByText(firstAnswer.content)
    // The gap read failed, so the existing recovery/check-response banner is
    // shown immediately instead of silently dropping the hole.
    expect(await screen.findByRole("alert")).toHaveTextContent(t.message.historyLoadFailed)
    expect(screen.getByRole("button", { name: t.message.checkResponse })).toBeInTheDocument()
    expect(screen.queryByText(missingAnswer.content)).not.toBeInTheDocument()

    // A new send supersedes that pending read but must still fill the earliest
    // hole; mark-before-await means it cannot be orphaned.
    fireEvent.change(composer(), { target: { value: secondQuestion.content } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByText(missingAnswer.content)
    expect(screen.getByText(secondAnswer.content)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: t.thread.loadEarlier })).toBeNull()
    expect(screen.queryByRole("button", { name: t.message.checkResponse })).toBeNull()
    expect(reads).toBe(2)
  })

  it("keeps the draft when an aborted identical-text send matches another tab's turn", async () => {
    const otherQuestion = userMessage(1, "Which task should I open?")
    const otherAnswer = assistantMessage(2, "Open the first task.")
    const ownQuestion = userMessage(3, "Show me the evidence.")
    const ownAnswer = assistantMessage(4, "Evidence is attached.")
    const identical = "Which task should I open?"
    let posts = 0
    installFetch((url, init) => {
      if (init.method === "POST" && url.includes("/messages")) {
        posts += 1
        const body = JSON.parse(String(init.body ?? "{}")) as { text?: string }
        if (body.text === identical) return Promise.reject(new TypeError("Connection lost after commit"))
        return sseResponse([
          { type: "user", message: ownQuestion },
          { type: "message", message: ownAnswer, conversation: conversationA },
          { type: "done" },
        ])
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        return jsonResponse({
          conversation: conversationA,
          // The other tab already persisted the identical question and a reply;
          // our aborted send produced no acknowledgement.
          messages: [otherQuestion, otherAnswer, ownQuestion, ownAnswer, userMessage(5, identical), assistantMessage(6, "Other tab answer.")],
          hasMore: false,
        })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id, initialMessages: [otherQuestion, otherAnswer] })} />)
    fireEvent.change(composer(), { target: { value: ownQuestion.content } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByText(ownAnswer.content)

    fireEvent.change(composer(), { target: { value: identical } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent(t.message.ambiguousRecovery)
    expect(composer()).toHaveValue(identical)
    expect(posts).toBe(2)
  })

  it("preserves a newer draft when checking an unacknowledged turn", async () => {
    let posts = 0
    let reads = 0
    installFetch((url, init) => {
      if (init.method === "POST" && url.includes("/messages")) {
        posts += 1
        return Promise.reject(new TypeError("Connection lost before acknowledgement"))
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        reads += 1
        return jsonResponse({ conversation: conversationA, messages: [], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "Original uncertain question" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByRole("button", { name: t.message.checkResponse })
    expect(composer().value).toBe("Original uncertain question")
    fireEvent.change(composer(), { target: { value: "My newer unsent draft" } })
    fireEvent.click(screen.getByRole("button", { name: t.message.checkResponse }))
    await waitFor(() => expect(reads).toBe(2))
    await screen.findByRole("button", { name: t.message.checkResponse })
    expect(composer().value).toBe("My newer unsent draft")
    expect(posts).toBe(1)
  })

  it("retries conversation creation instead of only dismissing its error", async () => {
    let creates = 0
    installFetch((url, init) => {
      if (init.method === "POST" && url === "/api/studio/conversations") {
        creates += 1
        return creates === 1 ? jsonResponse({ error: "unavailable" }, 503) : jsonResponse({ conversation: conversationA }, 201)
      }
      if (init.method === "POST" && url.includes("/messages")) {
        return sseResponse([
          { type: "user", message: userMessage(1, "Create and send") },
          { type: "message", message: assistantMessage(2, "Creation recovered."), conversation: conversationA },
          { type: "done" },
        ])
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps()} />)
    fireEvent.change(composer(), { target: { value: "Create and send" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    fireEvent.click(await screen.findByRole("button", { name: t.message.retry }))
    await screen.findByText("Creation recovered.")
    expect(creates).toBe(2)
    expect(messagesPostCall().body.text).toBe("Create and send")
  })
})

describe("StudioView starters and recovery history", () => {
  it("replaces the previous shop's starters while the new briefing loads", () => {
    installFetch(() => jsonResponse({ conversations: [] }))
    const oldAction = { id: "action:old", label: "Yik Yam launch", message: "Plan the Yik Yam launch" }
    const props = baseProps({ locationSlug: "yik-yam", chips: [oldAction] })
    const { rerender } = render(<StudioView {...props} />)
    expect(screen.getByRole("button", { name: oldAction.label })).toBeEnabled()
    fireEvent.change(screen.getByRole("combobox", { name: t.context.location }), { target: { value: "all" } })
    expect(screen.queryByRole("button", { name: oldAction.label })).toBeNull()
    const newAction = { id: "action:new", label: "All shops launch", message: "Plan the workspace launch" }
    rerender(<StudioView {...props} locationSlug="all" chips={[newAction]} />)
    expect(screen.getByRole("button", { name: newAction.label })).toBeEnabled()
  })

  it.each([{ status: "archived" }, { accessRole: "viewer" }] as const)("disables all starters for a read-only empty thread (%o)", overrides => {
    installFetch(() => jsonResponse({ conversations: [] }))
    render(<StudioView {...baseProps({ conversations: [{ ...conversationA, ...overrides }], activeConversationId: conversationA.id })} />)
    expect(composer()).toBeDisabled()
    for (const starter of screen.getByRole("list", { name: t.empty.eyebrow }).querySelectorAll("button")) {
      expect(starter).toBeDisabled()
      fireEvent.click(starter)
    }
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(0)
  })

  it("keeps an acknowledged question out of the send box and checks its own reply", async () => {
    const first = userMessage(1, "Which supplier should I call?")
    const other = userMessage(2, "When do we close?")
    const answer = assistantMessage(3, "We close at six.")
    let reads = 0
    installFetch((url, init) => {
      if (url.includes("/messages")) return sseResponse([{ type: "user", message: first }])
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        if (++reads === 1) return jsonResponse({ error: "unavailable" }, 503)
        return jsonResponse({ conversation: conversationA, messages: [first, other, answer], hasMore: false })
      }
      return jsonResponse({ conversations: [] })
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: first.content } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    const check = await screen.findByRole("button", { name: t.message.checkResponse })
    expect(composer()).toHaveValue("")
    expect(screen.getByRole("button", { name: t.composer.send })).toBeDisabled()
    fireEvent.click(check)
    await screen.findByText(answer.content)
    expect(screen.getByRole("alert")).toHaveTextContent(t.message.responsePending)
  })

  it("reads the intervening history when other turns fill the latest page", async () => {
    const existing = assistantMessage(1, "Previously loaded answer")
    const question = userMessage(2, "Which price list should I use?")
    const answer = assistantMessage(3, "Use the current price list.")
    const newer = Array.from({ length: 50 }, (_, i) => assistantMessage(i + 4, `Later message ${i}`))
    installFetch(url => {
      if (url.includes("/messages")) return sseResponse([{ type: "user", message: question }])
      if (url.includes("beforeSeq=4")) return jsonResponse({ conversation: conversationA, messages: [existing, question, answer], hasMore: false })
      return jsonResponse({ conversation: conversationA, messages: newer, hasMore: true })
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id, initialMessages: [existing] })} />)
    fireEvent.change(composer(), { target: { value: question.content } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByText(answer.content)
    expect(screen.getByText(newer[49].content)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: t.message.checkResponse })).toBeNull()
    expect(screen.queryByRole("button", { name: t.thread.loadEarlier })).toBeNull()
  })

  it("retains the older page after recovery and merges overlapping messages once", async () => {
    const old = assistantMessage(1, "Previously loaded answer")
    const recent = assistantMessage(2, "Latest answer before disconnect")
    const question = userMessage(3, "Continue this thread")
    installFetch(url => {
      if (url.includes("/messages")) return sseResponse([{ type: "user", message: question }])
      if (url.includes("beforeSeq=2")) return jsonResponse({ conversation: conversationA, messages: [old], hasMore: false })
      return jsonResponse({ conversation: conversationA, messages: [recent, question], hasMore: true })
    })
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id, initialMessages: [recent], initialHasMore: true })} />)
    fireEvent.click(screen.getByRole("button", { name: t.thread.loadEarlier }))
    await screen.findByText(old.content)
    fireEvent.change(composer(), { target: { value: question.content } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByRole("button", { name: t.message.checkResponse })
    expect(screen.getByText(old.content)).toBeVisible()
    expect(screen.getAllByText(recent.content)).toHaveLength(1)
    expect(screen.queryByRole("button", { name: t.thread.loadEarlier })).toBeNull()
  })
})

describe("StudioView interrupted-stream navigation", () => {
  it("does not replace a selected discussion with late recovery from a stopped stream", async () => {
    const stream = controlledSse()
    let finishRecovery!: (response: Response) => void
    const recovery = new Promise<Response>(resolve => { finishRecovery = resolve })
    let recoveryStarted = false
    installFetch((url, init) => {
      if (url.endsWith("/messages/cancel")) return jsonResponse({ status: "ended" })
      if (init.method === "POST" && url.includes("/messages")) {
        init.signal?.addEventListener("abort", () => stream.failAbort())
        return stream.response
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationA.id}`)) {
        recoveryStarted = true
        return recovery
      }
      if (init.method === "GET" && url.startsWith(`/api/studio/conversations/${conversationB.id}`)) {
        return jsonResponse({ conversation: conversationB, messages: [assistantMessage(2, "Second discussion remains selected.", [], conversationB)], hasMore: false })
      }
      return jsonResponse({ error: "unavailable" }, 500)
    })
    render(<StudioView {...baseProps({ conversations: [conversationA, conversationB], activeConversationId: conversationA.id })} />)
    fireEvent.change(composer(), { target: { value: "First discussion question" } })
    fireEvent.click(screen.getByRole("button", { name: t.composer.send }))
    await screen.findByRole("button", { name: t.composer.stop })
    fireEvent.click(screen.getByRole("button", { name: t.composer.stop }))
    await waitFor(() => expect(recoveryStarted).toBe(true))
    fireEvent.click(screen.getByRole("button", { name: conversationB.title }))
    await screen.findByText("Second discussion remains selected.")
    await act(async () => {
      finishRecovery(jsonResponse({ conversation: conversationA, messages: [assistantMessage(2, "Late first discussion answer.")], hasMore: false }))
    })
    expect(screen.getByText("Second discussion remains selected.")).toBeInTheDocument()
    expect(screen.queryByText("Late first discussion answer.")).not.toBeInTheDocument()
    expect(new URL(window.location.href).searchParams.get("chat")).toBe(conversationB.id)
  })
})

describe("StudioView dictation context ownership", () => {
  it.each(["new", "location", "select"] as const)("cancels dictation on %s without accepting a late transcript", async (navigation) => {
    class Recognition {
      static instances: Recognition[] = []
      lang = ""; continuous = false; interimResults = false
      onresult: ((event: import("@/lib/studio/speech").StudioSpeechEvent) => void) | null = null
      onerror: ((event: import("@/lib/studio/speech").StudioSpeechErrorEvent) => void) | null = null
      onend: (() => void) | null = null
      start = vi.fn(); stop = vi.fn(); abort = vi.fn()
      constructor() { Recognition.instances.push(this) }
    }
    vi.stubGlobal("SpeechRecognition", Recognition)
    let finishRead!: (response: Response) => void
    installFetch((url) => url.includes(conversationB.id)
      ? new Promise<Response>(resolve => { finishRead = resolve })
      : jsonResponse({ conversations: [] }))
    render(<StudioView {...baseProps({ conversations: [conversationA, conversationB], activeConversationId: navigation === "new" ? null : conversationA.id })} />)
    fireEvent.click(await screen.findByRole("button", { name: t.composer.voiceStart }))
    const recognition = Recognition.instances[0]
    if (navigation === "new") fireEvent.click(screen.getAllByRole("button", { name: t.rail.newChat })[0])
    if (navigation === "location") fireEvent.change(screen.getByRole("combobox", { name: t.context.location }), { target: { value: "yik-yam" } })
    if (navigation === "select") fireEvent.click(screen.getByRole("button", { name: conversationB.title }))
    expect(recognition.abort).toHaveBeenCalledOnce()
    const emit = () => recognition.onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal: true, 0: { transcript: "Wrong context" } } } })
    act(emit)
    expect(composer()).toHaveValue("")
    if (navigation === "select") {
      expect(composer()).toBeDisabled()
      await act(async () => finishRead(jsonResponse({ conversation: conversationB, messages: [], hasMore: false })))
      act(emit)
      expect(composer()).toBeEnabled()
      expect(composer()).toHaveValue("")
    }
    expect(screen.getByRole("button", { name: t.composer.voiceStart })).toHaveAttribute("aria-pressed", "false")
  })
})

it("clears a history error when Load earlier succeeds on the next attempt", async () => {
  let reads = 0
  installFetch(() => ++reads === 1
    ? jsonResponse({ error: "unavailable" }, 503)
    : jsonResponse({ conversation: conversationA, messages: [userMessage(1, "Earlier question")], hasMore: false }))
  render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id,
    initialMessages: [assistantMessage(2, "Current answer")], initialHasMore: true })} />)
  const earlier = screen.getByRole("button", { name: t.thread.loadEarlier })
  fireEvent.click(earlier)
  await screen.findByRole("alert")
  fireEvent.click(earlier)
  await screen.findByText("Earlier question")
  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.queryByRole("button", { name: t.message.retry })).toBeNull()
})

describe("StudioView terminal progress", () => {
  it.each(["en", "zh-HK", "zh-TW"] as const)("does not restart reading after the final message while done is held (%s)", async (locale) => {
    const copy = studioText(locale)
    const stream = controlledSse()
    installFetch(() => stream.response)
    render(<StudioView {...baseProps({ locale, conversations: [conversationA], activeConversationId: conversationA.id })} />)
    fireEvent.change(screen.getByLabelText(copy.composer.label), { target: { value: "A question" } })
    fireEvent.click(screen.getByRole("button", { name: copy.composer.send }))
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(copy.status.reading))
    await act(async () => stream.push({ type: "status", stage: "finishing" }))
    await act(async () => stream.push({ type: "message", message: assistantMessage(2, "Final reply"), conversation: conversationA }))
    expect(screen.getByText("Final reply")).toBeInTheDocument()
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
    // Final receipt is not terminal stream success: keep Stop/recovery semantics.
    expect(screen.getByRole("log")).toHaveAttribute("aria-busy", "true")
    expect(screen.getByRole("button", { name: copy.composer.stop })).toBeInTheDocument()
    await act(async () => stream.push({ type: "done" }))
    await waitFor(() => expect(screen.getByRole("log")).not.toHaveAttribute("aria-busy"))
    expect(screen.getByRole("button", { name: copy.composer.send })).toBeInTheDocument()
  })
})

describe("StudioView ??accessibility", () => {
  it("exposes the thread as a polite log and labels the composer", () => {
    installFetch(() => jsonResponse({ error: "unavailable" }, 500))
    render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id, initialMessages: [assistantMessage(1, "Ready.")] })} />)
    const log = screen.getByRole("log")
    expect(log).toHaveAttribute("aria-live", "polite")
    expect(composer()).toHaveAttribute("aria-describedby", "studio-composer-hint")
    expect(screen.getByRole("navigation", { name: t.rail.listLabel })).toBeInTheDocument()
  })
})


it.each(["editor", "viewer"] as const)("shows the shared chat without creator controls for a %s", accessRole => {
  render(<StudioView {...baseProps({ conversations: [{ ...conversationB, accessRole, shared: true }] })} />)
  expect(screen.getByRole("button", { name: conversationB.title })).toBeEnabled()
  expect(screen.queryByRole("button", { name: `${t.rail.rename}: ${conversationB.title}` })).toBeNull()
  expect(screen.queryByRole("button", { name: `${t.rail.archive}: ${conversationB.title}` })).toBeNull()
})

it("retains workspace-wide scope on the Tasks link and distinguishes participants", () => {
  const initialMessages = [
    { ...userMessage(1, "My question"), isOwn: true },
    { ...userMessage(2, "A colleague's question"), isOwn: false },
    assistantMessage(3, "View the tasks", [{ kind: "next_step", step: { kind: "open_actions" } }]),
  ]
  render(<StudioView {...baseProps({ activeConversationId: conversationA.id, conversations: [conversationA], locationSlug: "all", initialMessages })} />)
  expect(screen.getByRole("article", { name: "You" })).toHaveTextContent("My question")
  expect(screen.getByRole("article", { name: "Team member" })).toHaveTextContent("A colleague's question")
  expect(screen.getByRole("link", { name: t.message.openAction })).toHaveAttribute("href", `/en/owner/${WORKSPACE_SLUG}/actions?location=all`)
})

it.each(["active", "archived"] as const)("ignores a pending %s detail after its conversation was archived", async status => {
  let release!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { release = resolve })
  installFetch((url, init) => {
    if (url.includes(conversationB.id)) return init.method === "PATCH"
      ? jsonResponse({ conversation: { ...conversationB, status: "archived" } }) : pending
    return jsonResponse({ conversations: [] })
  })
  render(<StudioView {...baseProps({ activeConversationId: conversationA.id, conversations: [conversationA, conversationB] })} />)
  fireEvent.click(screen.getByRole("button", { name: conversationB.title }))
  fireEvent.click(screen.getByRole("button", { name: `${t.rail.archive}: ${conversationB.title}` }))
  await waitFor(() => expect(screen.queryByRole("button", { name: conversationB.title })).toBeNull())
  await act(async () => release(jsonResponse({ conversation: { ...conversationB, status }, messages: [userMessage(1, "Stale message", conversationB)], hasMore: false })))
  expect(screen.queryByText("Stale message")).toBeNull()
  expect(within(screen.getByRole("navigation", { name: t.rail.listLabel })).getByRole("button", { name: conversationA.title })).toHaveAttribute("aria-current", "page")
  expect(composer()).toBeEnabled()
})


it.each(["new", "select", "location"] as const)("clears attached evidence on %s", async navigation => {
  const current = { ...conversationA, locationId: "loc-1" }
  const next = { ...conversationB, locationId: "loc-1" }
  installFetch(url => {
    if (url.includes("/documents?")) return jsonResponse({ versions: [{ id: "menu", title: "Old menu", truncated: false }] })
    if (url.includes("/search?")) return jsonResponse({ records: [] })
    if (url.includes(next.id)) return jsonResponse({ conversation: next, messages: [], hasMore: false })
    return jsonResponse({ conversations: [] })
  })
  render(<StudioView {...baseProps({ locationSlug: "yik-yam", conversations: [current, next], activeConversationId: current.id })} />)
  fireEvent.click(screen.getByRole("button", { name: t.evidence.title }))
  fireEvent.click(await screen.findByRole("checkbox", { name: "Old menu" }))
  expect(screen.getByRole("button", { name: `${t.evidence.remove}: Old menu` })).toBeInTheDocument()
  if (navigation === "new") fireEvent.click(screen.getAllByRole("button", { name: t.header.newChat })[0])
  if (navigation === "select") fireEvent.click(screen.getByRole("button", { name: next.title }))
  if (navigation === "location") fireEvent.change(screen.getByRole("combobox", { name: t.context.location }), { target: { value: "all" } })
  await waitFor(() => expect(screen.queryByRole("button", { name: `${t.evidence.remove}: Old menu` })).toBeNull())
})

it("clears old rail rows and retries a failed location list even after starting a new chat", async () => {
  let reads = 0
  installFetch(() => ++reads === 1 ? jsonResponse({ error: "unavailable" }, 503) : jsonResponse({ conversations: [conversationB] }))
  render(<StudioView {...baseProps({ conversations: [conversationA], activeConversationId: conversationA.id })} />)
  fireEvent.change(screen.getByRole("combobox", { name: t.context.location }), { target: { value: "yik-yam" } })
  expect(screen.queryByRole("navigation", { name: t.rail.listLabel })).toBeNull()
  const retry = await screen.findByRole("button", { name: t.message.retry })
  fireEvent.click(screen.getAllByRole("button", { name: t.header.newChat })[0])
  fireEvent.click(retry)
  const rail = await screen.findByRole("navigation", { name: t.rail.listLabel })
  expect(within(rail).getByRole("button", { name: conversationB.title })).toBeInTheDocument()
  expect(within(rail).queryByRole("button", { name: conversationA.title })).toBeNull()
  expect(reads).toBe(2)
})

it("keeps a delayed rename out of the newly selected location", async () => {
  let finishRename!: (response: Response) => void
  const rename = new Promise<Response>(resolve => { finishRename = resolve })
  installFetch((_url, init) => init.method === "PATCH" ? rename : jsonResponse({ conversations: [conversationB] }))
  render(<StudioView {...baseProps({ conversations: [conversationA] })} />)
  fireEvent.click(screen.getByRole("button", { name: `${t.rail.rename}: ${conversationA.title}` }))
  fireEvent.change(screen.getByRole("textbox", { name: t.rail.rename }), { target: { value: "Renamed earlier chat" } })
  fireEvent.click(screen.getByRole("button", { name: t.rail.rename }))
  fireEvent.change(screen.getByRole("combobox", { name: t.context.location }), { target: { value: "yik-yam" } })
  await screen.findByRole("button", { name: conversationB.title })
  await act(async () => finishRename(jsonResponse({ conversation: { ...conversationA, title: "Renamed earlier chat" } })))
  const rail = screen.getByRole("navigation", { name: t.rail.listLabel })
  expect(within(rail).queryByRole("button", { name: "Renamed earlier chat" })).toBeNull()
  expect(within(rail).getByRole("button", { name: conversationB.title })).toBeInTheDocument()
})
