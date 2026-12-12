import type { Membership } from "@/lib/auth"
import type { Offer } from "@/lib/workspace/offers"

// Synthetic, loopback-only rehearsal inputs. Use with a fixed clock at 2026-12-13T02:00Z.
const workspace = {
  id: "10000000-0000-4000-8000-000000000001", slug: "fixture", is_demo: false,
  business_name: "山茶", market: "hk" as const, industry: "餐飲", instagram_handle: "omit",
}
const location = {
  id: "20000000-0000-4000-8000-000000000001", workspace_id: workspace.id,
  name: "Pier", address: " 1 Harbour Road ", district: "", place_id: "omit",
}
const member: Membership = {
  userId: "30000000-0000-4000-8000-000000000001", workspaceId: workspace.id, workspaceSlug: workspace.slug,
  email: "owner@example.test", role: "owner", locationScope: null,
}
const date = "2026-12-13T01:00:00.000Z"
const offer: Offer = {
  id: "40000000-0000-4000-8000-000000000001", workspaceId: workspace.id, locationId: location.id,
  title: "Lunch", details: "Tea\n麵", terms: "", currency: "HKD", priceAmount: 88.5,
  validFrom: "2026-12-13", validUntil: "2026-12-13", revision: 3, status: "confirmed", expired: false,
  confirmedAt: date, createdAt: date, updatedAt: date, claims: ["omit"], prohibitedTerms: ["omit"], assetId: null,
}
const snapshot = {
  businessName: "山茶", market: "hk", locationName: "Pier", address: "1 Harbour Road", district: null, industry: "餐飲",
  offer: { title: "Lunch", details: "Tea\n麵", terms: "", currency: "HKD", priceAmount: "88.5", validFrom: "2026-12-13", validUntil: "2026-12-13", revision: 3 },
} as const
export const fixture = { workspace, location, member, offer, snapshot, code: "ks1_" + "A".repeat(43), secret: "ab".repeat(32) }
