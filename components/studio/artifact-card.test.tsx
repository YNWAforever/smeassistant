// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { StudioArtifactCard } from "./artifact-card"

import { studioText } from "@/lib/studio/copy"
import type { StudioArtifactPart } from "@/lib/studio/types"

const t = studioText("en")
const ACTION_ID = "11111111-2222-4333-8444-555555555555"

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

const artifact: StudioArtifactPart = {
  kind: "artifact",
  actionId: ACTION_ID,
  actionTitle: "Promote the weekday lunch",
  artifactType: "social_post",
  title: "Weekday lunch post",
  body: "Come for lunch on Tuesday.",
  acceptanceCriteria: [],
  draftRunId: "run-1",
  requiresApproval: true,
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function renderCard() {
  render(
    <StudioArtifactCard
      locale="en"
      workspaceSlug="shop"
      locationSlug="all"
      conversationId={null}
      part={artifact}
      canSave
    />,
  )
}

describe("artifact version save refusals", () => {
  it.each([
    ["offer_changed", 409],
    ["offer_expired", 409],
    ["version_conflict", 409],
    ["assistant_draft_not_found", 404],
  ] as const)("shows the actionable %s sentence instead of a generic outage", async (code, status) => {
    fetchMock.mockResolvedValue(json({ error: code }, status))
    renderCard()
    fireEvent.click(screen.getByRole("button", { name: t.message.saveVersion }))
    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent(t.errors[code])
    expect(alert).not.toHaveTextContent(t.errors.unavailable)
  })

  it("still reports an unknown refusal honestly", async () => {
    fetchMock.mockResolvedValue(json({ error: "unavailable" }, 503))
    renderCard()
    fireEvent.click(screen.getByRole("button", { name: t.message.saveVersion }))
    expect(await screen.findByRole("alert")).toHaveTextContent(t.errors.unavailable)
  })
})
