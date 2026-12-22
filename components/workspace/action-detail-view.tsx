import { ActionDetailClient } from "@/components/workspace/action-detail-client"
import { ActionProgress } from "@/components/workspace/action-progress"
import type { ActionDetailClientProps } from "@/components/workspace/action-detail/types"

export type ActionDetailViewProps = ActionDetailClientProps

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
