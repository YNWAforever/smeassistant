import "server-only"
import { inLocationScope, type Membership } from "@/lib/auth"
import { offerRepository } from "@/lib/repositories/offers"
import { workspaceReadRepository } from "@/lib/repositories/workspace-read"
import { canUseOffer, marketCurrency, type Offer } from "@/lib/workspace/offers"
import { offerPromotionsEnabled } from "@/lib/workspace/offers-flag"
import { offerSchema, snapshotSchema, type Snapshot } from "./schema"
import { pageOwner } from "./sender"

function eligible(member: Membership, market: Snapshot["market"], offer: Offer) {
  if (offer.workspaceId !== member.workspaceId || offer.status !== "confirmed" || !offer.confirmedAt ||
      offer.expired !== false || !canUseOffer(member, offer.locationId) ||
      (offer.currency !== null && offer.currency !== marketCurrency(market))) return null

  const { title, details, terms, priceAmount, currency, validFrom, validUntil, revision } = offer
  const result = offerSchema.safeParse({
    title, details, terms, priceAmount: priceAmount === null ? null : String(priceAmount),
    currency, validFrom, validUntil, revision,
  })
  return result.success ? result.data : null
}

type Choice = { id: string; locationId: string | null; title: string }
export type SenderOptions = {
  owner: string
  workspaceId: string
  locations: { id: string; name: string; address: string | null }[]
  offers: Choice[] | null
  offersUnavailable?: boolean
}

export async function senderOptions(
  member: Membership, market: Snapshot["market"], locations: SenderOptions["locations"],
): Promise<SenderOptions | null> {
  const owner = pageOwner(member)
  if (!owner) return null
  const choices = locations.filter(l => inLocationScope(member, l.id)).map(({ id, name, address }) => ({ id, name, address }))
  let offers: Choice[] | null = null
  if (offerPromotionsEnabled() && choices.length) {
    // Keep the location-only path and existing connectors available during an offer outage.
    const rows = await offerRepository().list(member.workspaceId).catch(() => null)
    if (!rows) return { owner, workspaceId: member.workspaceId, locations: choices, offers: null, offersUnavailable: true }
    offers = rows.flatMap(row => {
      if (row.locationId !== null && !choices.some(l => l.id === row.locationId)) return []
      const offer = eligible(member, market, row)
      return offer ? [{ id: row.id, locationId: row.locationId, title: offer.title }] : []
    })
  }
  return { owner, workspaceId: member.workspaceId, locations: choices, offers }
}

export async function readSource(member: Membership, locationId: string, offerId: string | null) {
  if (member.role !== "owner" || !inLocationScope(member, locationId) || (offerId && !offerPromotionsEnabled())) return null
  const id = member.workspaceId
  const repo = workspaceReadRepository()
  const [workspaces, locations, row] = await Promise.all([
    repo.workspaces([id]), repo.locations([id]), offerId ? offerRepository().get(id, offerId) : null,
  ])
  const workspace = workspaces.find(w => w.id === id && w.slug === member.workspaceSlug && w.is_demo === false)
  const location = locations.find(l => l.id === locationId && l.workspace_id === id)
  if (!workspace || !location || (workspace.market !== "hk" && workspace.market !== "tw")) return null
  const offer = row && eligible(member, workspace.market, row)
  if (offerId && (!row || row.id !== offerId || !offer || (row.locationId !== null && row.locationId !== locationId))) return null

  const parsed = snapshotSchema.safeParse({
    businessName: workspace.business_name, market: workspace.market, industry: workspace.industry,
    locationName: location.name, address: location.address, district: location.district, offer,
  })
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > 65536 - 256) return null
  return { snapshot: parsed.data, offerScope: row?.locationId ?? null, confirmedAt: row?.confirmedAt ?? null }
}
