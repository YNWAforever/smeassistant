import { ActionDetailClient } from "@/components/workspace/action-detail-client"
import { ActionProgress } from "@/components/workspace/action-progress"
import type { PrototypeLocale } from "@/lib/copy"
import type { WorkspaceRole } from "@/lib/workspace/authorize-workspace"
import type { ActionDetailClientProps, OfferCardData } from "@/components/workspace/action-detail/types"
import type { ActionDetail, AuditEventRow } from "@/lib/workspace/queries-pages"
import type { InstagramPublishPanel, PublishPanel } from "@/lib/publishing/page-state"
import type { OwnerCheckContext } from "@/lib/workspace/owner-review-check"

export interface ActionDetailViewProps {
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
  approvedAssets: ActionDetailClientProps["approvedAssets"]
  offer?: OfferCardData | null
  latestVersionOfferRevision?: number | null
  offersEnabled?: boolean
  initialVersionId?: string | null
  initialCaptionPhotoId?: ActionDetailClientProps["initialCaptionPhotoId"]
  queueReturn?: ActionDetailClientProps["queueReturn"]
  /** P4.6: the Google publish card's data; null hides it (any other template, or a failed read). */
  publishPanel?: PublishPanel | null
  /** P20.2c: the Instagram publish card's data; null hides it (any other template, or a failed read). */
  instagramPublishPanel?: InstagramPublishPanel | null
  ownerCheck?: OwnerCheckContext
  ownerCheckIdentity?: string
  embedded?: boolean
  /** Arrived from a saved Studio draft. */
  studioHandoff?: boolean
  /** Return context validated by the server against current conversation access and location. */
  studioReturn?: { conversationId: string; locationSlug: string } | null
  /** When set, the header links to the Studio focused on this action. */
  studioHref?: string | null
}

/**
 * Server wrapper for the action detail page. The page has already authorised
 * the member (§3.9) and loaded the read model; the client editor owns the
 * draft/approval/export interactions against the Phase 4 routes (§3.2.3) and
 * calls router.refresh() after every accepted mutation so this server tree
 * re-renders from the database, never from optimistic state.
 */
export function ActionDetailView(props: ActionDetailViewProps) {
  return (
    <>
      <ActionDetailClient {...props} />
      <ActionProgress versions={props.detail.versions} locale={props.locale} showFlow={false} />
    </>
  )
}
