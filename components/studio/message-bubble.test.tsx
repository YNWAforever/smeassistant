// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { StudioMessageBubble } from "./message-bubble"
import { studioText } from "@/lib/studio/copy"
import type { StudioErrorCode, StudioMessage } from "@/lib/studio/types"

const reply: StudioMessage = {
  id: "m-1",
  conversationId: "chat",
  seq: 2,
  role: "assistant",
  content: "Here is an idea.",
  parts: [
    { kind: "text", text: "Here is an idea." },
    { kind: "next_step", step: { kind: "start_task", templateKey: "social-post", objective: "Post about our mango dessert" } },
  ],
  intent: null,
  createdAt: "2026-11-14T00:00:00Z",
}

describe("StudioMessageBubble start-task step", () => {
  afterEach(() => {
    cleanup()
    window.sessionStorage.clear()
  })

  it.each(["en", "zh-HK", "zh-TW"] as const)("links a %s draft request to Actions › New and keeps the owner's words out of the URL", (locale) => {
    render(<StudioMessageBubble locale={locale} workspaceSlug="shop" locationSlug="all" message={reply} canSaveVersions />)
    const link = screen.getByRole("link", { name: studioText(locale).message.startTask })
    expect(link.getAttribute("href")).toBe(`/${locale}/owner/shop/actions/new?template=social-post&location=all`)
    // jsdom cannot navigate; stop the default so only the hand-off is tested.
    link.addEventListener("click", (event) => event.preventDefault())
    fireEvent.click(link)
    expect(window.sessionStorage.getItem("kinnso:new-task-goal")).toBe(JSON.stringify({ templateKey: "social-post", objective: "Post about our mango dessert" }))
  })
})

describe("StudioMessageBubble provider warnings", () => {
  afterEach(cleanup)

  function warningMessage(locale: "en" | "zh-HK" | "zh-TW", code: string): StudioMessage {
    const text = studioText(locale).errors[code as StudioErrorCode]
    return {
      ...reply,
      id: `warning-${code}`,
      content: "I could not answer that turn.",
      parts: [{ kind: "text", text: "I could not answer that turn." }, { kind: "warning", code, text }],
    }
  }

  it.each(["en", "zh-HK", "zh-TW"] as const)("shows a localized manual retry only for a transient %s provider warning", (locale) => {
    const onRetryWarning = vi.fn()
    const t = studioText(locale)
    render(<StudioMessageBubble locale={locale} workspaceSlug="shop" locationSlug="all"
      message={warningMessage(locale, "ai_rate_limited")} canSaveVersions onRetryWarning={onRetryWarning} />)
    expect(screen.getByText(t.errors.ai_rate_limited)).toBeVisible()
    fireEvent.click(screen.getByRole("button", { name: t.message.retry }))
    expect(onRetryWarning).toHaveBeenCalledWith("ai_rate_limited")
  })

  it.each(["ai_allowance_exhausted", "ai_configuration", "ai_accounting_pending"])("keeps %s informational without an automatic retry", (code) => {
    const onRetryWarning = vi.fn()
    render(<StudioMessageBubble locale="en" workspaceSlug="shop" locationSlug="all"
      message={warningMessage("en", code)} canSaveVersions onRetryWarning={onRetryWarning} />)
    expect(screen.queryByRole("button", { name: studioText("en").message.retry })).not.toBeInTheDocument()
    expect(onRetryWarning).not.toHaveBeenCalled()
  })

  it("offers a manual retry for a generic transient provider failure", () => {
    const onRetryWarning = vi.fn()
    render(<StudioMessageBubble locale="en" workspaceSlug="shop" locationSlug="all"
      message={warningMessage("en", "ai_unavailable")} canSaveVersions onRetryWarning={onRetryWarning} />)
    fireEvent.click(screen.getByRole("button", { name: studioText("en").message.retry }))
    expect(onRetryWarning).toHaveBeenCalledWith("ai_unavailable")
  })
})
