import type { PrototypeLocale } from "@/lib/copy"
import type { InstagramPublishPanel, PublishPanel } from "@/lib/publishing/page-state"
import type { WorkspaceRole } from "@/lib/workspace/authorize-workspace"
import type { ActionDetail, AuditEventRow } from "@/lib/workspace/queries-pages"
import type { OwnerCheckContext } from "@/lib/workspace/owner-review-check"

export interface ActionDetailClientProps {
  locale: PrototypeLocale
  workspaceSlug: string
  workspaceId: string
  timezone: string
  role: WorkspaceRole
  inScope: boolean
  location: string
  detail: ActionDetail
  auditRows: AuditEventRow[]
  locations: Array<{ slug: string; name: string }>
  /** Approved image assets, offered when a social post needs an asset or explicit text-only (§3.7). */
  approvedAssets: Array<{ id: string; filename: string }>
  /**
   * P4.1: the confirmed offer an offer-promotion action is written from, with the
   * price already formatted by the server. Absent for every other action.
   */
  offer?: OfferCardData | null
  /** The revision the latest version recorded (version meta `offer_revision`); null when none was recorded. */
  latestVersionOfferRevision?: number | null
  /** Show the link to the Offers page (the page 404s while the flag is off). */
  offersEnabled?: boolean
  /** The exact version a `?version=` link names. An unavailable version fails closed. */
  initialVersionId?: string | null
  /** Studio exposes one authorized body. History contains no other draft text. */
  campaignReview?: boolean
  campaignHistory?: Pick<ActionDetail["versions"][number], "id" | "version_no" | "origin" | "approval_state" | "created_at">[]
  reviewActions?: {
    onSaved: (versionId: string) => void
    onDirtyChange?: (dirty: boolean) => void
    onRevoked?: () => void
  }
  /** P4.6: the Google publish card's data (review-response only); null hides it. The server stays the authority. */
  publishPanel?: PublishPanel | null
  /** P20.2c: the Instagram publish card's data (feed-post templates only); null hides it. The server stays the authority. */
  instagramPublishPanel?: InstagramPublishPanel | null
  ownerCheck?: OwnerCheckContext
  ownerCheckIdentity?: string
  /** Arrived from a saved Studio draft: show the edit/approve handoff banner. */
  studioHandoff?: boolean
  /** Return context validated by the server against current conversation access and location. */
  studioReturn?: { conversationId: string; locationSlug: string } | null
  /** When set, the header links to the Studio focused on this action. */
  studioHref?: string | null
  /** Shown in the Actions side panel, under the queue's own h1: the title becomes an h2. */
  embedded?: boolean
}

export interface OfferCardData {
  title: string
  terms?: string
  priceText: string | null
  validFrom: string
  validUntil: string
  revision: number
  status: "draft" | "confirmed" | "archived"
  expired: boolean
}


export type Busy = null | "run" | "save" | "approve" | "decide" | "export" | "copy" | "inputs" | "applied" | "profile"
export type PreviewRole = "owner" | "manager" | "viewer"
