// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { StudioConversation } from "@/lib/studio/types"
import { groupStudioConversations, STUDIO_RAIL_SEARCH_DEBOUNCE_MS, StudioConversationRail, studioRailDayKey, studioRailTimeZone } from "./conversation-rail"

const clientMocks = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock("@/lib/studio/client", () => ({ listStudioConversations: clientMocks.list }))

const conversation: StudioConversation = { id: "chat", title: "First chat", status: "active", locationId: null, createdAt: "2026-11-13T00:00:00Z", updatedAt: "2026-11-13T00:00:00Z", lastMessageAt: "2026-11-13T00:00:00Z", accessRole: "owner", shared: false }
const olderConversation: StudioConversation = { ...conversation, id: "older", title: "Budget review", lastMessageAt: "2026-10-01T00:00:00Z" }
const props = () => ({ locale: "en" as const, conversations: [conversation], activeId: "chat", disabled: false, open: true, onClose: vi.fn(), onSelect: vi.fn(), onNew: vi.fn(), onArchive: vi.fn(), onRename: vi.fn(async (id: string, title: string): Promise<StudioConversation> => ({ ...conversation, id, title })) })
function viewport(narrow: boolean) {
  const listeners = new Set<() => void>()
  const query = { matches: narrow, addEventListener: (_: string, listener: () => void) => listeners.add(listener), removeEventListener: (_: string, listener: () => void) => listeners.delete(listener) }
  vi.stubGlobal("matchMedia", vi.fn(() => query))
  return (value: boolean) => act(() => { query.matches = value; listeners.forEach((listener) => listener()) })
}
afterEach(() => { cleanup(); document.body.replaceChildren(); vi.unstubAllGlobals(); vi.useRealTimers(); clientMocks.list.mockReset() })

it("uses modal semantics on tablet/mobile and releases isolation when resized to desktop", () => {
  const resize = viewport(true)
  const trigger = document.createElement("button"); document.body.append(trigger); trigger.focus()
  render(<StudioConversationRail {...props()} />)
  expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true")
  expect(trigger).toHaveAttribute("inert")
  resize(false)
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  expect(trigger).not.toHaveAttribute("inert")
  trigger.remove()
})

it("consumes rename Escape without closing the drawer and restores row focus on cancel and save", async () => {
  viewport(true)
  const options = props()
  render(<StudioConversationRail {...options} />)
  fireEvent.click(screen.getByRole("button", { name: "Rename: First chat" }))
  const input = screen.getByRole("textbox", { name: "Rename" })
  const escaped = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
  fireEvent(input, escaped)
  expect(escaped.defaultPrevented).toBe(true)
  expect(options.onClose).not.toHaveBeenCalled()
  expect(screen.getByRole("button", { name: "First chat" })).toHaveFocus()
  fireEvent.click(screen.getByRole("button", { name: "Rename: First chat" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Rename" }), { target: { value: "Renamed" } })
  fireEvent.submit(screen.getByRole("textbox", { name: "Rename" }).closest("form")!)
  await waitFor(() => expect(screen.getByRole("button", { name: "First chat" })).toHaveFocus())
  expect(options.onRename).toHaveBeenCalledWith("chat", "Renamed")
})

it("keeps the desktop rail nonmodal and does not change focus when open changes", () => {
  viewport(false)
  const trigger = document.createElement("button"); document.body.append(trigger); trigger.focus()
  const options = props()
  const view = render(<StudioConversationRail {...options} open={false} />)
  view.rerender(<StudioConversationRail {...options} open />)
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  expect(trigger).not.toHaveAttribute("inert")
  expect(trigger).toHaveFocus()
})

it("returns focus on drawer dismissal and consumes Escape on rename buttons", () => {
  viewport(true)
  const trigger = document.createElement("button"); document.body.append(trigger); trigger.focus()
  const options = props()
  const view = render(<StudioConversationRail {...options} />)
  fireEvent.click(screen.getByRole("button", { name: "Rename: First chat" }))
  fireEvent.keyDown(screen.getByRole("button", { name: "Rename" }), { key: "Escape" })
  expect(options.onClose).not.toHaveBeenCalled()
  expect(screen.getByRole("button", { name: "First chat" })).toHaveFocus()
  fireEvent.keyDown(screen.getByRole("button", { name: "First chat" }), { key: "Escape" })
  expect(options.onClose).toHaveBeenCalledOnce()
  view.rerender(<StudioConversationRail {...options} open={false} />)
  expect(trigger).toHaveFocus()
})

it.each(["select", "new"])("does not steal intended composer focus after %s", (operation) => {
  viewport(true)
  const composer = document.createElement("textarea"); document.body.append(composer)
  const options = props()
  const view = render(<StudioConversationRail {...options} onSelect={() => composer.focus()} onNew={() => composer.focus()} />)
  const target = operation === "select" ? screen.getByRole("button", { name: "First chat" }) : screen.getByRole("button", { name: /new/i })
  fireEvent.click(target)
  expect(composer).toHaveFocus()
  view.unmount()
  expect(composer).toHaveFocus()
  composer.remove()
})

it("groups by the workspace timezone's calendar day, not the browser day", () => {
  expect(studioRailTimeZone()).toBe("Asia/Hong_Kong")
  expect(studioRailTimeZone("Asia/Taipei")).toBe("Asia/Taipei")
  expect(studioRailTimeZone("Not/AZone")).toBe("Asia/Hong_Kong")
  // 01:30 on the 22nd in Hong Kong, even though the ISO instant is still the
  // 21st in UTC: the old UTC slice would have put this under the 21st.
  expect(studioRailDayKey("2026-11-21T17:30:00Z", "Asia/Hong_Kong")).toBe("2026-11-22")
  expect(studioRailDayKey("2026-11-21T17:30:00Z", "Asia/Taipei")).toBe("2026-11-22")
  expect(studioRailDayKey("2026-11-21T17:30:00Z", "UTC")).toBe("2026-11-21")
  const now = new Date("2026-11-21T18:00:00Z")
  const today = { ...conversation, id: "late", lastMessageAt: "2026-11-21T17:30:00Z" }
  const yesterday = { ...conversation, id: "yesterday", lastMessageAt: "2026-11-20T17:00:00Z" }
  const older = { ...conversation, id: "older", lastMessageAt: "2026-11-19T16:30:00Z" }
  const groups = groupStudioConversations([older, yesterday, today], { locale: "en", now, timezone: "Asia/Hong_Kong", untitledLabel: "New conversation" })
  expect(groups.map((group) => group.bucket)).toEqual(["today", "yesterday", "2026-11-20"])
  expect(groups[0].items.map((item) => item.id)).toEqual(["late"])
  expect(groups[1].items.map((item) => item.id)).toEqual(["yesterday"])
  expect(groups[2].items.map((item) => item.id)).toEqual(["older"])
  expect(groups[2].label).toContain("2026")
  expect(groups[2].label).not.toContain("Nov 19")
  // The same instant in a UTC workspace falls on an earlier calendar day, so the
  // grouping follows the passed workspace zone rather than a hard-coded market.
  const utcGroups = groupStudioConversations([older], { locale: "en", now, timezone: "UTC", untitledLabel: "New conversation" })
  expect(utcGroups[0].bucket).toBe("2026-11-19")
})

it("renders the StudioView list notice instead of the empty state when no query is active", () => {
  viewport(false)
  const options = props()
  const view = render(<StudioConversationRail {...options} conversations={[]} listNotice={<p>List notice</p>} />)
  expect(screen.getByText("List notice")).toBeInTheDocument()
  expect(screen.queryByText("No conversations yet")).not.toBeInTheDocument()
  // A search owns the empty result copy, not the branch-list notice.
  fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "zzz" } })
  expect(screen.queryByText("List notice")).not.toBeInTheDocument()
  expect(screen.getByText("No matching conversations.")).toBeInTheDocument()
  view.unmount()
})

it("has no always-present status region until a search is active", () => {
  viewport(false)
  render(<StudioConversationRail {...props()} />)
  expect(screen.queryByRole("status")).not.toBeInTheDocument()
  fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "first" } })
  expect(screen.getByRole("status")).toHaveTextContent("Search conversations: 1")
})

it("searches the full history through the listing API and shows older matches", async () => {
  vi.useFakeTimers()
  clientMocks.list.mockResolvedValue({ ok: true, data: [olderConversation] })
  viewport(false)
  render(<StudioConversationRail {...props()} workspaceId="workspace-1" locationId="location-1" />)
  fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "  budget  " } })
  await act(async () => { await vi.advanceTimersByTimeAsync(STUDIO_RAIL_SEARCH_DEBOUNCE_MS) })
  expect(clientMocks.list).toHaveBeenCalledWith("workspace-1", "location-1", "budget", expect.any(AbortSignal))
  expect(screen.getByRole("button", { name: "Budget review" })).toBeInTheDocument()
  // The newest-page row is not a local-filter casualty anymore: the server list
  // replaces the rail's rows while the query is active.
  expect(screen.queryByRole("button", { name: "First chat" })).not.toBeInTheDocument()
  expect(screen.getByRole("status")).toHaveTextContent("Search conversations: 1")
})

it("keeps a renamed older search result and removes an archived one", async () => {
  vi.useFakeTimers()
  viewport(false)
  clientMocks.list.mockResolvedValue({ ok: true, data: [olderConversation] })
  const options = props()
  render(<StudioConversationRail {...options} workspaceId="workspace-1" locationId={null} />)
  fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "budget" } })
  await act(async () => { await vi.advanceTimersByTimeAsync(STUDIO_RAIL_SEARCH_DEBOUNCE_MS) })
  fireEvent.click(screen.getByRole("button", { name: "Rename: Budget review" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Rename" }), { target: { value: "Old budget" } })
  await act(async () => {
    fireEvent.submit(screen.getByRole("textbox", { name: "Rename" }).closest("form")!)
  })
  expect(options.onRename).toHaveBeenCalledWith("older", "Old budget")
  expect(screen.getByRole("button", { name: "Old budget" })).toBeInTheDocument()
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Archive: Old budget" }))
  })
  expect(options.onArchive).toHaveBeenCalledWith("older")
  expect(screen.queryByRole("button", { name: "Old budget" })).not.toBeInTheDocument()
})

it("keeps an older search result when its archive is refused", async () => {
  vi.useFakeTimers()
  viewport(false)
  clientMocks.list.mockResolvedValue({ ok: true, data: [olderConversation] })
  const options = { ...props(), onArchive: vi.fn(async () => false) }
  render(<StudioConversationRail {...options} workspaceId="workspace-1" locationId={null} />)
  fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "budget" } })
  await act(async () => { await vi.advanceTimersByTimeAsync(STUDIO_RAIL_SEARCH_DEBOUNCE_MS) })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Archive: Budget review" }))
  })
  expect(options.onArchive).toHaveBeenCalledWith("older")
  expect(screen.getByRole("button", { name: "Budget review" })).toBeInTheDocument()
})

it("drops a renamed search result once its saved title no longer matches the query", async () => {
  vi.useFakeTimers()
  viewport(false)
  clientMocks.list.mockResolvedValue({ ok: true, data: [olderConversation] })
  const options = props()
  render(<StudioConversationRail {...options} workspaceId="workspace-1" locationId={null} />)
  fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "budget" } })
  await act(async () => { await vi.advanceTimersByTimeAsync(STUDIO_RAIL_SEARCH_DEBOUNCE_MS) })
  fireEvent.click(screen.getByRole("button", { name: "Rename: Budget review" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Rename" }), { target: { value: "Dinner plan" } })
  await act(async () => {
    fireEvent.submit(screen.getByRole("textbox", { name: "Rename" }).closest("form")!)
  })
  expect(options.onRename).toHaveBeenCalledWith("older", "Dinner plan")
  // The row no longer matches "budget", exactly as a fresh server search would
  // decide; it must not linger as a stale result.
  expect(screen.queryByRole("button", { name: "Dinner plan" })).not.toBeInTheDocument()
  expect(screen.getByRole("status")).toHaveTextContent("Search conversations: 0")
})

it("shows the persisted whitespace-normalised title after an older search result is renamed", async () => {
  vi.useFakeTimers()
  viewport(false)
  clientMocks.list.mockResolvedValue({ ok: true, data: [olderConversation] })
  // The repository collapses runs of whitespace: the saved row is authoritative.
  const options = { ...props(), onRename: vi.fn(async (_id: string, _title: string): Promise<StudioConversation> => ({ ...olderConversation, title: "budget report" })) }
  render(<StudioConversationRail {...options} workspaceId="workspace-1" locationId={null} />)
  fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "budget" } })
  await act(async () => { await vi.advanceTimersByTimeAsync(STUDIO_RAIL_SEARCH_DEBOUNCE_MS) })
  fireEvent.click(screen.getByRole("button", { name: "Rename: Budget review" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Rename" }), { target: { value: "budget   report" } })
  await act(async () => {
    fireEvent.submit(screen.getByRole("textbox", { name: "Rename" }).closest("form")!)
  })
  expect(options.onRename).toHaveBeenCalledWith("older", "budget   report")
  expect(screen.getByRole("button", { name: "budget report" })).toBeInTheDocument()
})

it("falls back to the local title filter without a workspace id", () => {
  viewport(false)
  render(<StudioConversationRail {...props()} conversations={[conversation, olderConversation]} />)
  fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "budget" } })
  expect(screen.getByRole("button", { name: "Budget review" })).toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "First chat" })).not.toBeInTheDocument()
  expect(clientMocks.list).not.toHaveBeenCalled()
})
