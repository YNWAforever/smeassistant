// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import { StudioMessageBubble } from "./message-bubble"
import { studioText } from "@/lib/studio/copy"
import type { StudioMessage } from "@/lib/studio/types"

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
