import { beforeEach, describe, expect, it, vi } from "vitest"

const getAction = vi.fn()
const getOffer = vi.fn()
vi.mock("@/lib/repositories/offers", () => ({ offerRepository: () => ({ get: getOffer }) }))
vi.mock("@/lib/publishing/page-state", () => ({ loadPublishPanel: async () => null, loadInstagramPublishPanel: async () => null }))
vi.mock("@/lib/workspace/assets", () => ({ listAssets: async () => [], assetLocationScope: () => null }))
vi.mock("@/lib/workspace/queries-pages", () => ({ getAction: (...a: unknown[]) => getAction(...a), getActivity: async () => [] }))

import { loadActionDetailProps } from "@/lib/workspace/action-detail-props"
import type { OwnerPageContext } from "@/lib/workspace/page-context"

const page = { ctx: { workspace: { id: "w" } } } as unknown as OwnerPageContext

describe("loadActionDetailProps", () => {
  beforeEach(() => getAction.mockReset())

  it.each(["not-a-uuid", "1", "00000000-0000-4000-8000-00000000000g", "' or 1=1"])("is null for %j without reading", async (id) => {
    await expect(loadActionDetailProps(page, id, null)).resolves.toBeNull()
    expect(getAction).not.toHaveBeenCalled()
  })

  it("keeps historical action access but hides live fields after an out-of-scope move", async () => {
    const actor = {
      locale: "en", membership: { role: "manager", workspaceId: "w", locationScope: ["old"] },
      ctx: { workspace: { id: "w" }, locations: [] },
    } as unknown as OwnerPageContext
    const id = "00000000-0000-4000-8000-000000000001"
    const detail = { action: { location: { id: "old" }, templateKey: "offer-instagram-post" }, offerId: "o", versions: [], runs: [] }
    getAction.mockResolvedValue(detail)
    const current = { id: "o", workspaceId: "w", locationId: "new", title: "Private new title", priceAmount: null, currency: null }
    getOffer.mockResolvedValue(current)
    const result = await loadActionDetailProps(actor, id, null)
    expect(result?.detail).toBe(detail)
    expect(result?.offer).toBeNull()
    getOffer.mockResolvedValue({ ...current, locationId: "old" })
    expect((await loadActionDetailProps(actor, id, null))?.offer?.title).toBe(current.title)
  })

  it("reads a UUID and is null when the action is not in this workspace", async () => {
    getAction.mockResolvedValue(null)
    await expect(loadActionDetailProps(page, "00000000-0000-4000-8000-000000000000", null)).resolves.toBeNull()
    expect(getAction).toHaveBeenCalledWith(page.ctx, "00000000-0000-4000-8000-000000000000")
  })
})
