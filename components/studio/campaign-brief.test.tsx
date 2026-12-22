// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import type { StudioCampaignInputs } from "@/lib/studio/campaign"
import { StudioCampaignBrief, type StudioCampaignBriefProps } from "./campaign-brief"
import { StudioDraftProvider, type DraftSlot } from "./draft-session"

afterEach(cleanup)

const slot: DraftSlot = {
  locale: "en", label: "Central", workspaceId: "ws", userId: "owner", locationId: "a", conversationId: null,
}
const offer = {
  id: "set", title: "Lunch set", details: "Rice and tea", terms: "Weekdays only", price: null,
  validFrom: "2026-12-01", validUntil: "2026-12-20", revision: 3, canEdit: true,
}
const campaign: StudioCampaignInputs = {
  status: "ready", aiStatus: "ready", voice: "warm", locationSlug: "central",
  offers: [offer], offerCount: 1, otherScopes: false,
}
function brief(overrides: Partial<StudioCampaignBriefProps> = {}) {
  return (
    <StudioDraftProvider locale="en" workspaceSlug="cafe">
      <StudioCampaignBrief key={overrides.resume?.requestId} slot={slot} workspaceSlug="cafe" locationName="Central" campaign={campaign}
        onPlanInChat={vi.fn()} onSwitchScope={vi.fn()} {...overrides} />
    </StudioDraftProvider>
  )
}
const prepare = () => screen.getByRole("button", { name: "Prepare draft" })
const goal = () => screen.getByLabelText(/What should this promotion achieve/)

it("shows labeled confirmed facts and the existing no-price text", () => {
  render(brief())
  expect(screen.getByText("Central")).toBeInTheDocument()
  expect(screen.getByText("Lunch set")).toBeInTheDocument()
  expect(screen.getByText("Price")).toBeInTheDocument()
  expect(screen.getByText("No fixed price")).toBeInTheDocument()
  expect(screen.getByText("Valid")).toBeInTheDocument()
  expect(screen.getByText("What the offer includes")).toBeInTheDocument()
  expect(screen.getByText("Terms")).toBeInTheDocument()
  expect(screen.getByText("Rice and tea")).toBeInTheDocument()
  expect(screen.getByText("Weekdays only")).toBeInTheDocument()
  expect(screen.getByText(/1 Dec 2026.*20 Dec 2026/)).toBeInTheDocument()
  expect(screen.queryByText(/HK\$|NT\$|\bLINE\b|WhatsApp/i)).toBeNull()
  expect(screen.queryByRole("combobox")).toBeNull()
  expect(screen.getByText(/Warm/)).toBeInTheDocument()
  expect(screen.getByText(/first.*approved version/i)).toBeInTheDocument()
  expect(screen.getByText(/task review panel/i)).toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "Switch location" })).toBeNull()
})

it("shows Not recorded for empty details and terms, and hides edit when the offer is not editable", () => {
  render(brief({ campaign: { ...campaign, offers: [{ ...offer, details: "", terms: "", canEdit: false }] } }))
  expect(screen.getAllByText("Not recorded")).toHaveLength(2)
  expect(screen.queryByRole("link", { name: "Edit this offer" })).toBeNull()
})

it("links an editable offer to the existing Offers form and keeps the Studio return", () => {
  render(brief())
  expect(screen.getByRole("link", { name: "Edit this offer" })).toHaveAttribute(
    "href",
    "/en/owner/cafe/actions/new?mode=offer&editOffer=set&fromStudio=1&location=central",
  )
})

it("uses the Hong Kong and Taiwan missing-fact and edit labels", () => {
  const hk = render(brief({
    slot: { ...slot, locale: "zh-HK" },
    campaign: { ...campaign, offers: [{ ...offer, details: "", terms: "", canEdit: true }] },
  }))
  expect(screen.getAllByText("未記錄")).toHaveLength(2)
  expect(screen.getByRole("link", { name: "修改此優惠" })).toBeInTheDocument()
  hk.unmount()
  render(brief({
    slot: { ...slot, locale: "zh-TW" },
    campaign: { ...campaign, offers: [{ ...offer, details: "", terms: "", canEdit: true }] },
  }))
  expect(screen.getAllByText("未記錄")).toHaveLength(2)
  expect(screen.getByRole("link", { name: "編輯這項優惠" })).toBeInTheDocument()
})

it("missing voice is requested once and only an explicit offer, voice and channel can be prepared", () => {
  const onPrepare = vi.fn()
  const second = { ...offer, id: "tea", title: "Tea", price: "NT$80" }
  render(brief({ campaign: { ...campaign, offers: [offer, second], offerCount: 2, voice: null }, onPrepare }))
  expect(prepare()).toBeDisabled()
  fireEvent.change(goal(), { target: { value: "  Afternoon visits  " } })
  fireEvent.change(screen.getByLabelText(/Who is it for/), { target: { value: "   " } })
  fireEvent.change(screen.getByLabelText(/Booking instruction/), { target: { value: "  Ask at the counter  " } })
  fireEvent.change(screen.getByRole("combobox", { name: "Confirmed offer" }), { target: { value: "tea" } })
  expect(screen.getByText("NT$80")).toBeInTheDocument()
  expect(prepare()).toBeDisabled()
  fireEvent.change(screen.getByRole("combobox", { name: "Brand voice" }), { target: { value: "direct" } })
  expect(prepare()).toBeDisabled()
  fireEvent.click(screen.getByRole("radio", { name: /Instagram/ }))
  fireEvent.click(screen.getByRole("radio", { name: /Google Business/ }))
  expect(screen.getByRole("radio", { name: /Instagram/ })).not.toBeChecked()
  fireEvent.compositionStart(goal())
  fireEvent.keyDown(goal(), { key: "Enter", isComposing: true })
  expect(prepare()).toBeDisabled()
  fireEvent.compositionEnd(goal())
  expect(onPrepare).not.toHaveBeenCalled()
  fireEvent.click(prepare())
  expect(onPrepare).toHaveBeenCalledExactlyOnceWith({
    offer: second, voice: "direct", channel: "google",
    brief: { goal: "Afternoon visits", bookingInstruction: "Ask at the counter" },
  })
})

it.each([/What should this promotion achieve/, /Who is it for/, /Booking instruction/])(
  "accepts 240 trimmed characters and rejects 241 without truncating %s", label => {
    const onPrepare = vi.fn()
    render(brief({ onPrepare }))
    fireEvent.change(goal(), { target: { value: "Lunch" } })
    fireEvent.click(screen.getByRole("radio", { name: /Instagram/ }))
    const field = screen.getByLabelText(label)
    fireEvent.change(field, { target: { value: "茶".repeat(241) } })
    expect(field).toHaveAttribute("aria-invalid", "true")
    expect(field).toHaveValue("茶".repeat(241))
    expect(screen.getByRole("alert")).toHaveTextContent("240")
    expect(prepare()).toBeDisabled()
    fireEvent.change(field, { target: { value: " " + "茶".repeat(240) + " " } })
    expect(prepare()).toBeEnabled()
    expect(onPrepare).not.toHaveBeenCalled()
  },
)

it.each(["paused", "unconfigured"] as const)("keeps the brief editable with AI %s", aiStatus => {
  const onPrepare = vi.fn()
  const view = render(brief({ onPrepare, campaign: { ...campaign, aiStatus } }))
  fireEvent.change(goal(), { target: { value: "Bring in regulars" } })
  fireEvent.click(screen.getByRole("radio", { name: /Instagram/ }))
  expect(prepare()).toBeDisabled()
  expect(screen.getByRole("link", { name: "Open Tasks" })).toHaveAttribute("href", "/en/owner/cafe/actions?location=central")
  view.rerender(brief({ onPrepare }))
  expect(goal()).toHaveValue("Bring in regulars")
  fireEvent.click(prepare())
  expect(onPrepare).toHaveBeenCalledExactlyOnceWith({ offer, channel: "instagram", voice: "warm", brief: { goal: "Bring in regulars" } })
})

it("isolates edited fields across campaign requests in the same conversation", () => {
  const onPrepare = vi.fn()
  const other = { ...offer, id: "tea", title: "Tea set" }
  const props = {
    slot: { ...slot, conversationId: "chat" }, onPrepare,
    campaign: { ...campaign, voice: null, offers: [offer, other], offerCount: 2 },
  }
  const first = { conversationId: "chat", requestId: "first", baseVersionId: null, offerId: "set",
    expectedOfferRevision: 3, channel: "instagram" as const, brief: { goal: "Lunch" } }
  const second = { ...first, requestId: "second", offerId: "tea", brief: { goal: "Afternoon tea" }, voice: "direct" as const }
  const booking = () => screen.getByLabelText(/Booking instruction/)
  const voice = () => screen.getByRole("combobox", { name: "Brand voice" })
  const view = render(brief({ ...props, resume: first }))
  fireEvent.change(goal(), { target: { value: "Lunch regulars" } })
  fireEvent.change(booking(), { target: { value: "Book at the counter" } })
  fireEvent.change(voice(), { target: { value: "playful" } })

  view.rerender(brief({ ...props, resume: second }))
  expect(screen.getByText("Tea set")).toBeInTheDocument()
  expect(goal()).toHaveValue("Afternoon tea")
  expect(booking()).toHaveValue("")
  expect(voice()).toHaveValue("direct")
  fireEvent.change(screen.getByLabelText(/Who is it for/), { target: { value: "Neighbours" } })
  fireEvent.click(prepare())
  expect(onPrepare).toHaveBeenCalledExactlyOnceWith({
    offer: other, channel: "instagram", voice: "direct", brief: { goal: "Afternoon tea", audience: "Neighbours" },
  })

  view.rerender(brief({ ...props, resume: first }))
  expect(goal()).toHaveValue("Lunch regulars")
  expect(booking()).toHaveValue("Book at the counter")
  expect(voice()).toHaveValue("playful")
  expect(screen.getByLabelText(/Who is it for/)).toHaveValue("")
})

it("restores only the linked offer and channel on resume without submitting", () => {
  const onPrepare = vi.fn()
  const resume = { conversationId: "chat", requestId: "run", baseVersionId: null, offerId: "set",
    expectedOfferRevision: 3, channel: "instagram" as const, brief: { goal: "Lunch visits" } }
  const saved = { onPrepare, resume, slot: { ...slot, conversationId: "chat" } }
  const view = render(brief(saved))
  expect(goal()).toHaveValue("Lunch visits")
  expect(screen.getByRole("radio", { name: /Instagram/ })).toBeChecked()
  expect(screen.getByRole("radio", { name: /Google Business/ })).toBeDisabled()
  view.rerender(brief({ ...saved, campaign: { ...campaign, offers: [{ ...offer, revision: 4 }] } }))
  expect(screen.queryByText("Rice and tea")).toBeNull()
  expect(prepare()).toBeDisabled()
  expect(onPrepare).not.toHaveBeenCalled()
})
