import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const getAction = vi.fn()
const getOffer = vi.fn()
vi.mock("@/lib/repositories/offers", () => ({ offerRepository: () => ({ get: getOffer }) }))
vi.mock("@/lib/publishing/page-state", () => ({ loadPublishPanel: async () => null, loadInstagramPublishPanel: async () => null }))
vi.mock("@/lib/workspace/assets", () => ({ listAssets: async () => [], assetLocationScope: () => null }))
vi.mock("@/lib/workspace/queries-pages", () => ({ getAction: (...a: unknown[]) => getAction(...a), getActivity: async () => [] }))

import { loadActionDetailProps, loadCampaignReview } from "@/lib/workspace/action-detail-props"
import type { OwnerPageContext } from "@/lib/workspace/page-context"

const page = { ctx: { workspace: { id: "w" } } } as unknown as OwnerPageContext

const read = vi.hoisted(() => vi.fn())
vi.mock("@/lib/repositories/studio-campaign-state", () => ({ readCampaignStates: read }))

describe("loadCampaignReview", () => {
  const workspaceId = "bbbbbbbb-1111-4111-8111-111111111111"
  const actionId = "bbbbbbbb-2222-4222-8222-222222222222"
  const conversationId = "bbbbbbbb-3333-4333-8333-333333333333"
  const requestId = "bbbbbbbb-4444-4444-8444-444444444444"
  const versionId = "bbbbbbbb-5555-4555-8555-555555555555"
  const ref = { conversationId, requestId, versionId }
  const owner = {
    locale: "en", membership: { workspaceId, role: "owner", userId: "actor" }, locationSlug: "shop",
    query: { chat: conversationId }, ctx: { workspace: { id: workspaceId }, locations: [{ id: "s", slug: "shop" }] },
  } as unknown as OwnerPageContext
  const state = {
    requestId, actionId, status: "ready", channel: "google", newerWork: false, version: { versionId },
    command: { conversationId, requestId, offerId: "offer", expectedOfferRevision: 2 },
  }
  const detail = { action: { id: actionId, location: { id: "s", slug: "shop" }, templateKey: "offer-google-post" },
    offerId: "offer", versions: [{ id: versionId, action_id: actionId, offerRevision: 2, version_no: 2, author_type: "agent", origin: "agent_run" }], runs: [] }
  beforeEach(() => {
    for (const k of ["CONVERSATION_HOME_ENABLED", "CONVERSATION_STUDIO_ENABLED", "OFFER_PROMOTIONS_ENABLED", "STUDIO_CAMPAIGN_ENABLED"]) vi.stubEnv(k, "true")
    vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", workspaceId)
    vi.stubEnv("VERCEL", undefined)
    vi.stubEnv("VERCEL_ENV", undefined)
    getAction.mockReset().mockResolvedValue(detail)
    getOffer.mockResolvedValue({ id: "offer", locationId: "s", title: "Soup", terms: "Dine in", revision: 2, status: "confirmed", expired: false, priceAmount: null, currency: null })
    read.mockReset().mockResolvedValue([state])
  })
  afterEach(() => { vi.unstubAllEnvs() })

  it("loads the exact authorized task and leaves publishing outside the campaign panel", async () => {
    expect(await loadCampaignReview(owner, ref)).toMatchObject({
      initialVersionId: versionId, publishPanel: null, instagramPublishPanel: null, studioHref: null,
      detail, location: "shop", campaignReview: true, offer: { terms: "Dine in" },
    })
    expect(getAction).toHaveBeenCalledWith(owner.ctx, actionId)
    expect(read).toHaveBeenCalledWith({ workspaceId, conversationId, locationId: "s" }, "actor", [requestId])
  })

  it("opens the linked original or the latest member edit with read-only history, never an unrelated body", async () => {
    const edit = { ...detail.versions[0], id: "bbbbbbbb-6666-4666-8666-666666666666", version_no: 3,
      origin: "manual", author_type: "user", body: "Member wording" }
    const old = { ...detail.versions[0], id: "bbbbbbbb-7777-4777-8777-777777777777", version_no: 1,
      approval_state: "approved", body: "Other campaign wording" }
    read.mockResolvedValue([{ ...state, latestEdit: { versionId: edit.id } }])
    getAction.mockResolvedValue({ ...detail, action: { ...detail.action, assignee: { id: "internal", name: "Private assignee" } },
      versions: [{ ...edit, author_user_id: "private-user", reviewer_comment: "Internal note" }, ...detail.versions, old],
      profile: { facts: { note: "Profile only" } } })
    const result = await loadCampaignReview(owner, { ...ref, versionId: edit.id })
    expect(result?.detail.versions).toMatchObject([edit])
    expect(result?.campaignHistory).toMatchObject([{ version_no: 3, origin: "manual" }, { version_no: 2, origin: "agent_run" }, { version_no: 1 }])
    expect(JSON.stringify(result)).not.toMatch(/Other campaign wording|Profile only|Private assignee|private-user|Internal note/)
    expect((await loadCampaignReview(owner, ref))?.detail.versions).toMatchObject(detail.versions)
    expect(await loadCampaignReview(owner, { ...ref, versionId: old.id })).toBeNull()
    getAction.mockResolvedValue({ ...detail, versions: [old, edit, ...detail.versions] })
    expect(await loadCampaignReview(owner, { ...ref, versionId: edit.id })).toBeNull()
  })

  it("refuses a moved offer and a version from another action", async () => {
    getOffer.mockResolvedValueOnce({ locationId: "other", title: "Elsewhere", revision: 2, status: "confirmed", expired: false, priceAmount: null, currency: null })
    expect(await loadCampaignReview(owner, ref)).toBeNull()
    getAction.mockResolvedValueOnce({ ...detail, versions: [{ ...detail.versions[0], action_id: "another" }] })
    expect(await loadCampaignReview(owner, ref)).toBeNull()
    getAction.mockResolvedValueOnce({ ...detail, action: { ...detail.action, templateKey: "offer-instagram-post" } })
    expect(await loadCampaignReview(owner, ref)).toBeNull()
  })

  it("rejects an action override and a viewer before reading any campaign data", async () => {
    expect(await loadCampaignReview({ ...owner, query: { ...owner.query, action: actionId } }, ref)).toBeNull()
    expect(await loadCampaignReview({ ...owner, membership: { ...owner.membership, role: "viewer" } }, ref)).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it("does not read a task for missing grants, a viewer, a different conversation or an unrelated version", async () => {
    for (const value of [null, { ...state, command: undefined }, { ...state, status: "changed" }]) {
      read.mockResolvedValueOnce(value ? [value] : [])
      expect(await loadCampaignReview(owner, ref)).toBeNull()
    }
    expect(await loadCampaignReview(owner, { ...ref, conversationId: requestId })).toBeNull()
    expect(await loadCampaignReview(owner, { ...ref, versionId: actionId })).toBeNull()
    expect(getAction).not.toHaveBeenCalled()
  })

  it("stops when the task or offer changes between the authorized read and review", async () => {
    getAction.mockResolvedValueOnce({ ...detail, versions: [] })
    expect(await loadCampaignReview(owner, ref)).toBeNull()
    getOffer.mockResolvedValueOnce({ locationId: "s", status: "confirmed", expired: false, revision: 3, priceAmount: null, currency: null })
    expect(await loadCampaignReview(owner, ref)).toBeNull()
  })
})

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
