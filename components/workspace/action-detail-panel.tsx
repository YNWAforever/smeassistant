import { LazyActionDetailClient } from "@/components/workspace/action-detail-lazy"
import { ActionProgress } from "@/components/workspace/action-progress"
import type { ActionDetailViewProps } from "@/components/workspace/action-detail-view"
import type { ActionDetailClientProps } from "@/components/workspace/action-detail/types"

/** ActionDetailView for the Actions side panel: the same detail, with the editor loaded on demand. */
export function ActionDetailPanel(props: ActionDetailViewProps & { panelNavigation: NonNullable<ActionDetailClientProps["panelNavigation"]> }) {
  return (
    <>
      <LazyActionDetailClient {...props} embedded />
      <ActionProgress versions={props.detail.versions} locale={props.locale} showFlow={false} />
    </>
  )
}
