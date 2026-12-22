// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import { StudioDraftProvider } from "./draft-session"

const refresh = vi.hoisted(() => vi.fn())

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it("refreshes the server tree when a returning tab reports the campaign has been removed", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, {
    status: 204, headers: { "X-Sme-Campaign-Enabled": "false" },
  })))
  render(
    <StudioDraftProvider locale="en" workspaceSlug="shop" userId="owner-1" workspaceId="workspace-1"
      refreshServerState={refresh}>
      <p>Studio</p>
    </StudioDraftProvider>,
  )

  await act(async () => {
    window.dispatchEvent(new Event("focus"))
  })

  await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
  expect(fetch).toHaveBeenCalledWith(
    "/api/studio/conversations?workspaceId=workspace-1",
    expect.objectContaining({
      method: "HEAD",
      credentials: "same-origin",
      headers: { "x-sme-expected-actor": "owner-1" },
    }),
  )
  expect(screen.getByText("Studio")).toBeVisible()
})
