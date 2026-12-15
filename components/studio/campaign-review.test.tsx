// @vitest-environment jsdom
import { Component, type ReactNode } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { ActionDetailViewProps } from "@/components/workspace/action-detail-view"
import { CampaignReview } from "./campaign-review"

const replace = vi.hoisted(() => vi.fn())
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }))
vi.mock("@/components/workspace/action-detail-panel", async () => {
  throw new Error("Failed to load the task editor chunk")
})

// Catch a leaked rejection the way the outer route would.
class RouteBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <p role="alert">Route failed</p> : this.props.children }
}

const authorized = {
  initialVersionId: "v2", inScope: true, role: "owner",
  detail: { action: { id: "task", templateKey: "offer-google-post" }, versions: [{ id: "v2", action_id: "task" }] },
} as ActionDetailViewProps
function sheet(review: ActionDetailViewProps | null) {
  return <RouteBoundary><CampaignReview locale="en" workspaceSlug="shop" locationSlug="all"
    workspaceId="workspace" userId="owner" conversationId="chat" requestId="request" review={review} /></RouteBoundary>
}
afterEach(() => { cleanup(); vi.clearAllMocks() })

it("keeps the authorized task link and Close inside the review when the lazy editor import rejects", async () => {
  const view = render(sheet(authorized), { onCaughtError: () => {} })
  expect(await screen.findByRole("alert")).toHaveTextContent(/open the task to review this version/i)
  expect(screen.getByRole("dialog")).toBeVisible()
  expect(screen.getByRole("link", { name: "Open task" })).toHaveAttribute("href",
    "/en/owner/shop/actions/task?location=all&chat=chat&from=studio&version=v2")
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(replace).toHaveBeenCalledExactlyOnceWith("/en/owner/shop/conversation?location=all&chat=chat#studio-campaign-request", { scroll: false })
  view.rerender(sheet(null))
  expect(screen.queryByRole("link", { name: "Open task" })).toBeNull()
})

it("never offers the task fallback on an unauthorized or missing review", () => {
  const view = render(sheet(null))
  for (const change of [{ inScope: false }, { role: "viewer" as const }, { initialVersionId: "other" }]) {
    view.rerender(sheet({ ...authorized, ...change }))
    expect(screen.queryByRole("link", { name: "Open task" })).toBeNull()
  }
})

it("hides review text while the window is unfocused and returns only after access is revalidated", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal("fetch", fetcher)
  render(sheet(authorized))
  expect(screen.getByRole("dialog")).toBeVisible()
  expect(screen.getByRole("link", { name: "Open task" })).toBeVisible()

  fireEvent(window, new Event("blur"))
  expect(screen.queryByRole("link", { name: "Open task" })).toBeNull()
  expect(screen.getByRole("status")).toHaveTextContent(/review hidden until your access is verified/i)

  await act(async () => {
    window.dispatchEvent(new Event("focus"))
  })
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
  expect(fetcher).toHaveBeenCalledWith(
    "/api/studio/conversations?workspaceId=workspace",
    expect.objectContaining({
      method: "HEAD",
      headers: { "x-sme-expected-actor": "owner" },
    }),
  )
  await waitFor(() => expect(screen.getByRole("link", { name: "Open task" })).toBeVisible())
})

it("keeps an open review concealed when returning as a different actor", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", fetcher);
  render(sheet(authorized), { onCaughtError: () => {} });
  expect(screen.getByRole("link", { name: "Open task" })).toBeVisible();
  fireEvent(window, new Event("blur"));
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  expect(screen.getByRole("status")).toHaveTextContent(/review hidden until your access is verified/i);
  expect(screen.queryByRole("link", { name: "Open task" })).toBeNull();
  expect(screen.getByRole("button", { name: "Close" })).toBeVisible();
});
