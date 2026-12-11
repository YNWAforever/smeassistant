// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

const status = vi.hoisted(() => ({ pending: false }))
vi.mock("next/link", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), useLinkStatus: () => status }))

import { LinkPendingArrow } from "./link-pending"

describe("LinkPendingArrow (QA F-12)", () => {
  it("is a plain arrow until the link is tapped", () => {
    status.pending = false
    const html = renderToStaticMarkup(<LinkPendingArrow locale="en" />)
    expect(html).toContain("lucide-arrow-right")
    expect(html).not.toContain("data-link-pending")
  })

  it("spins and announces loading while the task page loads", () => {
    status.pending = true
    const html = renderToStaticMarkup(<LinkPendingArrow locale="zh-HK" />)
    expect(html).toContain("data-link-pending")
    expect(html).toContain("animate-spin")
    expect(html).toContain("載入中…")
  })
})
