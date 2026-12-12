// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { fixture } from "@/lib/kinnso/fixture"
import { KinnsoSender } from "./kinnso-sender"

const { workspace, offer, location, snapshot, code } = fixture
const options = {
  owner: "a".repeat(64), workspaceId: workspace.id, locations: [location, { ...location, name: "Central", id: "other" }],
  offers: [{ id: offer.id, title: offer.title, locationId: location.id }, { id: "shared", title: "Shared", locationId: null }],
}
const serverTime = Math.floor(Date.now() / 1000) * 1000
const review = {
  fingerprint: "b".repeat(64), snapshot,
  destination: { recipient: "Private Café", branch: "Harbour", expiresAt: new Date(serverTime + 60000).toISOString() },
}
const post = vi.fn()
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto)
  vi.stubGlobal("fetch", post)
  post.mockResolvedValueOnce(Response.json(review, { headers: { Date: new Date(serverTime).toUTCString() } }))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); post.mockReset() })

async function openReview() {
  render(<KinnsoSender locale="en" options={options} />)
  fireEvent.change(screen.getByLabelText("Source location"), { target: { value: location.id } })
  fireEvent.change(screen.getByLabelText("Offer (optional)"), { target: { value: offer.id } })
  fireEvent.change(screen.getByLabelText("One-time Kinnso code"), { target: { value: code } })
  fireEvent.click(screen.getByRole("button", { name: "Preview" }))
  expect(await screen.findByText("Private Café")).toBeVisible()
}
it("hashes locally, previews exact private data and requires explicit approval", async () => {
  await openReview()
  expect(post.mock.calls[0][0]).toBe("/api/kinnso")
  const request = post.mock.calls[0][1]
  expect(request).toMatchObject({ method: "POST", cache: "no-store", redirect: "error", credentials: "same-origin" })
  expect(request.body).not.toContain(code)
  expect(JSON.parse(request.body)).toEqual({
    action: "preview", owner: options.owner, workspaceId: options.workspaceId, locationId: location.id, offerId: offer.id,
    codeHash: createHash("sha256").update(code).digest("hex"),
  })
  for (const value of ["Harbour", "山茶", "1 Harbour Road", "餐飲", "Tea 麵", "HKD 88.5", "3"]) {
    expect(screen.getByText(value)).toBeVisible()
  }
  const send = screen.getByRole("button", { name: "Send to Kinnso" })
  expect(send).toBeDisabled()
  fireEvent.click(screen.getByRole("checkbox"))
  post.mockResolvedValueOnce(Response.json({ ok: true }))
  fireEvent.click(send)
  fireEvent.click(send)
  expect(await screen.findByRole("status")).toHaveTextContent(/sent privately/i)
  expect(post).toHaveBeenCalledTimes(2)
  expect(JSON.parse(post.mock.calls[1][1].body)).toEqual({
    ...JSON.parse(request.body), action: "deliver", approved: true, fingerprint: review.fingerprint,
  })
  expect(screen.queryByText("Private Café")).toBeNull()
})
it("clears stale consent, filters offers and never sends on edit", async () => {
  await openReview()
  fireEvent.click(screen.getByRole("checkbox"))
  fireEvent.change(screen.getByLabelText("Source location"), { target: { value: "other" } })
  expect(screen.queryByRole("checkbox")).toBeNull()
  expect(screen.queryByText("Lunch")).toBeNull()
  expect(screen.getByText("Shared")).toBeInTheDocument()
  expect(post).toHaveBeenCalledTimes(1)
})
it("offers a manual identical retry after an uncertain delivery, then clears stale review", async () => {
  await openReview()
  post.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(Response.json({}, { status: 409 }))
  fireEvent.click(screen.getByRole("checkbox"))
  const send = screen.getByRole("button", { name: "Send to Kinnso" })
  fireEvent.click(send)
  expect(await screen.findByRole("alert")).toHaveTextContent(/inbox/i)
  expect(post).toHaveBeenCalledTimes(2)
  fireEvent.click(send)
  expect(await screen.findByText(/preview again/i)).toBeVisible()
  expect(post.mock.calls[2][1].body).toBe(post.mock.calls[1][1].body)
  expect(screen.queryByRole("checkbox")).toBeNull()
})
it("clears an unusable code and directs the owner to the inbox instead of another preview", async () => {
  await openReview()
  post.mockResolvedValueOnce(Response.json({ ok: false }, { status: 410 }))
  fireEvent.click(screen.getByRole("checkbox"))
  fireEvent.click(screen.getByRole("button", { name: "Send to Kinnso" }))
  const alert = await screen.findByRole("alert")
  expect(alert).toHaveTextContent(/private Kinnso inbox before requesting another code/i)
  expect(alert).not.toHaveTextContent(/preview again|unconfirmed/i)
  expect(screen.getByLabelText("One-time Kinnso code")).toHaveValue("")
  expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled()
  expect(post).toHaveBeenCalledTimes(2)
})

async function loseDelivery() {
  await openReview()
  post.mockRejectedValueOnce(new Error("response lost"))
  fireEvent.click(screen.getByRole("checkbox"))
  fireEvent.click(screen.getByRole("button", { name: "Send to Kinnso" }))
  expect(await screen.findByRole("alert")).toHaveTextContent(/inbox/i)
}

function expectInboxFirst() {
  expect(screen.queryByRole("checkbox")).toBeNull()
  expect(screen.getByRole("alert")).toHaveTextContent(/unconfirmed.*private Kinnso inbox before requesting another code/i)
  expect(screen.queryByText(/request a new one|retry with this same code/i)).toBeNull()
}

it("preserves an unresolved delivery when the preview expires", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"], now: serverTime })
  await loseDelivery()
  act(() => vi.advanceTimersByTime(60000))
  expectInboxFirst()
  expect(post).toHaveBeenCalledTimes(2)
})

it("preserves an unresolved delivery when an identical retry returns 410", async () => {
  await loseDelivery()
  post.mockResolvedValueOnce(Response.json({}, { status: 410 }))
  fireEvent.click(screen.getByRole("button", { name: "Send to Kinnso" }))
  await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull())
  expectInboxFirst()
  expect(post.mock.calls[2][1].body).toBe(post.mock.calls[1][1].body)
})

it("uses server validity even with a fast device clock and a clock change after consent", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"], now: serverTime + 3600000 })
  await openReview()
  fireEvent.click(screen.getByRole("checkbox"))
  vi.setSystemTime(serverTime + 7200000)
  act(() => vi.advanceTimersByTime(30000))
  expect(screen.getByRole("checkbox")).toBeChecked()
  act(() => vi.advanceTimersByTime(30000))
  expect(screen.queryByRole("checkbox")).toBeNull()
  expect(screen.getByRole("alert")).not.toHaveTextContent(/unconfirmed/i)
  expect(post).toHaveBeenCalledTimes(1)
})

it("clears uncertainty after successful replay", async () => {
  await loseDelivery()
  post.mockResolvedValueOnce(Response.json({ ok: true }))
  fireEvent.click(screen.getByRole("button", { name: "Send to Kinnso" }))
  expect(await screen.findByRole("status")).toHaveTextContent(/sent privately/i)
  fireEvent.click(screen.getByRole("button", { name: "Send another" }))
  expect(screen.queryByRole("alert")).toBeNull()
})

it("explains an unavailable offer list and keeps location-only preview available", () => {
  render(<KinnsoSender locale="en" options={{ ...options, offers: null, offersUnavailable: true }} />)
  expect(screen.getByText(/offers couldn’t be loaded/i)).toBeVisible()
  fireEvent.change(screen.getByLabelText("Source location"), { target: { value: location.id } })
  fireEvent.change(screen.getByLabelText("One-time Kinnso code"), { target: { value: code } })
  expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled()
})

it.each(["zh-HK", "zh-TW"] as const)("localises the owner panel and respects dark offers in %s", locale => {
  render(<KinnsoSender locale={locale} options={{ ...options, offers: null }} />)
  expect(screen.getByRole("heading", { name: "傳送至 Kinnso" })).toBeVisible()
  expect(screen.getAllByRole("combobox")).toHaveLength(1)
  expect(screen.getByRole("button", { name: "預覽" })).toBeDisabled()
})
