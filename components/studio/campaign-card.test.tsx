// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { CampaignState } from "@/lib/studio/campaign-state"
import { StudioCampaignCard } from "./campaign-card"

afterEach(cleanup)

const command = {
  requestId: "request", conversationId: "chat", channel: "instagram" as const, offerId: "offer",
  expectedOfferRevision: 2, baseVersionId: null, brief: { goal: "Lunch" },
}
const work = { requestId: command.requestId, actionId: "task", runId: "run", command, channel: command.channel }
const version = { versionId: "original", versionNo: 1, approval: "draft", body: "Original wording", warnings: ["Check dates"] }
const ready = { ...work, status: "ready", version, newerWork: false } as const
const props = {
  locale: "en" as const, workspaceSlug: "shop", locationSlug: "central",
  onRefine: vi.fn(), onCheck: vi.fn(), onRetry: vi.fn(), onEditBrief: vi.fn(),
}
const card = (state: CampaignState) => <StudioCampaignCard {...props} state={state} />

it("does not advertise generation on a completed action but keeps the authorized review link", () => {
  render(card({ ...ready, canGenerate: false }))
  expect(screen.getByRole("link", { name: "Review version 1" })).toBeVisible()
  expect(screen.queryByRole("button", { name: "Refine in chat" })).toBeNull()
  expect(screen.queryByRole("button", { name: "Edit brief" })).toBeNull()
})

it("keeps the exact draft and warnings distinct from its approved edit", () => {
  const latestEdit = { ...version, versionId: "edit", versionNo: 2, body: "Edited wording", approval: "approved", warnings: ["Check location"] }
  render(card({ ...ready, latestEdit }))
  expect(screen.getByText("Edited wording")).toBeVisible()
  expect(screen.getByText("Check location")).toBeVisible()
  expect(screen.getByText("Original wording")).not.toBeVisible()
  fireEvent.click(screen.getByText("Original version 1"))
  expect(screen.getByText("Original wording")).toBeVisible()
  expect(screen.getByText("Check dates")).toBeVisible()
  expect(screen.getByRole("link", { name: "Review version 1" })).toHaveAttribute("href", expect.stringContaining("version=original"))
  expect(screen.getByRole("link", { name: "Review version 2" })).toHaveAttribute("href", expect.stringContaining("version=edit"))
  expect(screen.queryByRole("button", { name: /copy|approve/i })).toBeNull()
})

it("never offers refinement against superseded work or a read-only reference", () => {
  const view = render(card({ ...ready, newerWork: true }))
  expect(screen.getByText(/newer version/i)).toBeVisible()
  expect(screen.queryByRole("button", { name: "Refine in chat" })).toBeNull()
  view.rerender(card({ ...ready, command: undefined }))
  expect(screen.getByText(version.body)).toBeVisible()
  expect(screen.queryByRole("link")).toBeNull()
  expect(screen.queryByRole("button")).toBeNull()
})

it("allows checks while pending and one deliberate retry only after a retryable terminal failure", () => {
  const view = render(card({ ...work, status: "pending", usagePending: false }))
  fireEvent.click(screen.getByRole("button", { name: "Check status" }))
  expect(props.onCheck).toHaveBeenCalledOnce()
  expect(props.onRetry).not.toHaveBeenCalled()
  const failure = { ...work, status: "failed", usagePending: false, retryable: true } as const
  for (const state of [{ ...failure, usagePending: true }, { ...failure, command: undefined },
    { ...failure, retryable: false }, { ...failure, status: "changed" as const }]) {
    view.rerender(card(state))
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
  }
  view.rerender(card(failure))
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  expect(props.onRetry).toHaveBeenCalledOnce()
})

it.each(["zh-HK", "zh-TW"] as const)("uses localized copy for an unavailable reference in %s", locale => {
  render(<StudioCampaignCard {...props} locale={locale} state={{ requestId: "private", status: "unavailable" }} />)
  expect(screen.getByRole("status")).toHaveTextContent(/推廣/)
  expect(screen.queryByText(/private|unavailable/)).toBeNull()
  expect(screen.queryByRole("button")).toBeNull()
})
