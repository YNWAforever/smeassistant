// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ bulk: vi.fn() }))
vi.mock("@/lib/studio/client", () => ({
  importStudioConversationsBulk: (...args: unknown[]) => mocks.bulk(...args),
}))

import { LegacyNotesBanner } from "./legacy-notes-banner"
import { legacyNotesCopy, legacyNotesText } from "@/lib/copy-legacy-notes"
import { conversationImportsKey, readConversationImports } from "@/lib/workspace/conversation-imports"
import { writeConversationThreads } from "@/lib/workspace/conversation-store"

const copy = legacyNotesCopy.en
const WORKSPACE = "workspace-1"
const USER = "user-1"
const LOCATION = "location-1"
const OTHER_LOCATION = "location-2"
const createdAt = "2026-11-09T00:00:00.000Z"
const scope = { userId: USER, workspaceId: WORKSPACE, locationId: LOCATION }

function thread(id: string, title = id) {
  return { id, title, notes: [`${id} note`], actionIds: [], createdAt, updatedAt: createdAt }
}

function conversation(id: string, title: string) {
  return { id, title, status: "active", locationId: null, createdAt, updatedAt: createdAt, lastMessageAt: createdAt }
}

const props = {
  locale: "en" as const,
  workspaceId: WORKSPACE,
  workspaceSlug: "shop",
  userId: USER,
  locationId: LOCATION,
  locationSlug: "branch",
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  mocks.bulk.mockReset()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it("imports only the branch's pending local threads and publishes the aligned rows to the rail", async () => {
  writeConversationThreads(localStorage, scope, [thread("t1"), thread("t2")])
  localStorage.setItem(conversationImportsKey(scope), JSON.stringify({ t1: "conversation-0" }))
  const imported = conversation("conversation-2", "t2")
  mocks.bulk.mockResolvedValueOnce({ ok: true, data: { conversations: [imported], messageCount: 1 } })
  const onImported = vi.fn()

  render(<LegacyNotesBanner {...props} onImported={onImported} />)
  fireEvent.click(await screen.findByRole("button", { name: copy.banner.import }))

  await waitFor(() => expect(onImported).toHaveBeenCalledWith([imported]))
  expect(mocks.bulk).toHaveBeenCalledWith(WORKSPACE, {
    locationId: LOCATION,
    threads: [{ title: "t2", notes: ["t2 note"], localThreadId: "t2" }],
  })
  expect(readConversationImports(localStorage, scope)).toEqual({ t1: "conversation-0", t2: "conversation-2" })
  expect(screen.queryByRole("button", { name: copy.banner.import })).not.toBeInTheDocument()
  expect(screen.getByRole("status")).toHaveTextContent(legacyNotesText(copy, "imported", 1))
})

it("never notifies the new rail when an old scope's import settles after the branch changed", async () => {
  writeConversationThreads(localStorage, scope, [thread("t1")])
  let resolveBulk!: (value: unknown) => void
  mocks.bulk.mockReturnValueOnce(new Promise((resolve) => { resolveBulk = resolve }))
  const onImported = vi.fn()

  const view = render(<LegacyNotesBanner {...props} onImported={onImported} />)
  fireEvent.click(await screen.findByRole("button", { name: copy.banner.import }))
  // Same instance, new branch (the real parent also keys the banner; this test
  // proves the component itself refuses the stale completion).
  view.rerender(<LegacyNotesBanner {...props} locationId={OTHER_LOCATION} locationSlug="other" onImported={onImported} />)
  await act(async () => {
    resolveBulk({ ok: true, data: { conversations: [conversation("conversation-1", "t1")], messageCount: 1 } })
  })

  await waitFor(() => expect(mocks.bulk).toHaveBeenCalled())
  expect(onImported).not.toHaveBeenCalled()
})

it("stops offering threads another tab imported and asks the parent to refresh the rail once", async () => {
  writeConversationThreads(localStorage, scope, [thread("t1")])
  const onImported = vi.fn()
  const onExternalImport = vi.fn()
  render(<LegacyNotesBanner {...props} onImported={onImported} onExternalImport={onExternalImport} />)
  await screen.findByRole("button", { name: copy.banner.import })

  localStorage.setItem(conversationImportsKey(scope), JSON.stringify({ t1: "conversation-1" }))
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: "some-other-key" }))
    window.dispatchEvent(new StorageEvent("storage", { key: conversationImportsKey(scope) }))
  })

  await waitFor(() => expect(screen.queryByRole("button", { name: copy.banner.import })).not.toBeInTheDocument())
  expect(onImported).not.toHaveBeenCalled()
  expect(onExternalImport).toHaveBeenCalledTimes(1)
  expect(screen.getByRole("status")).toHaveTextContent(legacyNotesText(copy, "imported", 1))
})

it("keeps the local threads and shows the retry copy when the import request fails", async () => {
  writeConversationThreads(localStorage, scope, [thread("t1")])
  mocks.bulk.mockResolvedValueOnce({ ok: false, status: 503, code: "unavailable", error: "import failed" })
  const onImported = vi.fn()
  render(<LegacyNotesBanner {...props} onImported={onImported} />)
  fireEvent.click(await screen.findByRole("button", { name: copy.banner.import }))

  expect(await screen.findByRole("alert")).toHaveTextContent(copy.banner.failed)
  expect(screen.getByRole("button", { name: copy.banner.import })).toBeInTheDocument()
  expect(onImported).not.toHaveBeenCalled()
})

it("does not offer an import that the member's role cannot perform", async () => {
  writeConversationThreads(localStorage, scope, [thread("t1")])
  render(<LegacyNotesBanner {...props} canImport={false} onImported={vi.fn()} />)
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(screen.queryByText(copy.banner.title)).not.toBeInTheDocument()
  expect(screen.queryByRole("button", { name: copy.banner.import })).not.toBeInTheDocument()
  expect(mocks.bulk).not.toHaveBeenCalled()
})

it("keeps the real server import in this tab when localStorage refuses the mapping and retries a permanent save", async () => {
  writeConversationThreads(localStorage, scope, [thread("t1")])
  const imported = conversation("conversation-1", "t1")
  mocks.bulk.mockResolvedValue({ ok: true, data: { conversations: [imported], messageCount: 1 } })
  const onImported = vi.fn()
  const view = render(<LegacyNotesBanner {...props} onImported={onImported} />)
  await screen.findByRole("button", { name: copy.banner.import })
  const setItem = Storage.prototype.setItem
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
    if (this === window.localStorage && key === conversationImportsKey(scope)) throw new Error("quota")
    return setItem.call(this, key, value)
  })

  fireEvent.click(screen.getByRole("button", { name: copy.banner.import }))

  await waitFor(() => expect(onImported).toHaveBeenCalledWith([imported]))
  expect(await screen.findByRole("alert")).toHaveTextContent(copy.banner.limitedStorage)
  expect(screen.queryByRole("button", { name: copy.banner.import })).not.toBeInTheDocument()
  expect(sessionStorage.getItem(conversationImportsKey(scope))).toContain("conversation-1")

  // Navigating away and back must not offer the same note for import again.
  view.unmount()
  render(<LegacyNotesBanner {...props} onImported={onImported} />)
  expect(await screen.findByRole("alert")).toHaveTextContent(copy.banner.limitedStorage)
  expect(screen.queryByRole("button", { name: copy.banner.import })).not.toBeInTheDocument()

  // localStorage recovers; the explicit retry makes the mapping permanent.
  spy.mockRestore()
  fireEvent.click(screen.getByRole("button", { name: copy.banner.retrySave }))
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument())
  expect(readConversationImports(localStorage, scope)).toEqual({ t1: "conversation-1" })
})

it("keeps the local threads and reports a mapping failure when both storage areas refuse the write", async () => {
  writeConversationThreads(localStorage, scope, [thread("t1")])
  const imported = conversation("conversation-1", "t1")
  mocks.bulk.mockResolvedValue({ ok: true, data: { conversations: [imported], messageCount: 1 } })
  const onImported = vi.fn()
  render(<LegacyNotesBanner {...props} onImported={onImported} />)
  await screen.findByRole("button", { name: copy.banner.import })
  const setItem = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
    if (key === conversationImportsKey(scope)) throw new Error("quota")
    return setItem.call(this, key, value)
  })

  fireEvent.click(screen.getByRole("button", { name: copy.banner.import }))

  await waitFor(() => expect(onImported).toHaveBeenCalledWith([imported]))
  expect(await screen.findByRole("alert")).toHaveTextContent(copy.banner.mappingFailed)
  expect(readConversationImports(localStorage, scope)).toEqual({})
  expect(screen.getByRole("button", { name: copy.banner.import })).toBeInTheDocument()
})
