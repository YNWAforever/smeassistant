"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { lazy, Suspense, useState } from "react"
import { AlertTriangle, Check, CloudOff } from "lucide-react"
import { toast } from "sonner"

import { RoleNotice } from "@/components/states/role-notice"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { copy, homeReviewCopy } from "@/lib/copy"
import { deliveryCopy } from "@/lib/copy-delivery"
import { formatDateTime, withLocation } from "@/lib/workspace/format"
import { EvidenceTab } from "@/components/workspace/action-detail/evidence-tab"
import { OwnerSteps, editorStep } from "@/components/workspace/action-detail/owner-steps"
import { WorkflowTab } from "@/components/workspace/action-detail/workflow-tab"
import { DetailHeader } from "@/components/workspace/action-detail/detail-header"
import { VerificationResult } from "@/components/workspace/action-detail/verification-result"
import { DraftEditorCard } from "@/components/workspace/action-detail/draft-editor-card"
import { ApprovalPanel, ConfirmVersionDialog, VersionDetails } from "@/components/workspace/action-detail/approval-panel"
import { HistoryTab } from "@/components/workspace/action-detail/history-tab"
import { StickyApprovalBar } from "@/components/workspace/action-detail/sticky-approval-bar"
import { useActionEditor } from "@/components/workspace/action-detail/use-action-editor"
import { originLabel } from "@/components/workspace/action-detail/helpers"
import type { ActionDetailClientProps } from "@/components/workspace/action-detail/types"

const ReviewPilotDraft = lazy(() => import("./action-detail/single-review-draft").then(module => ({ default: module.ReviewPilotDraft })))

export type { ActionDetailClientProps, OfferCardData } from "@/components/workspace/action-detail/types"
export { ownerInputPatch } from "@/components/workspace/action-detail/helpers"

export function ActionDetailClient(props: ActionDetailClientProps) {
  // An unavailable campaign cannot retain a previously authorized editor.
  // A new version from the server starts with its own text and decisions.
  if (props.campaignReview) {
    if (!props.inScope || props.role === "viewer" || !props.initialVersionId ||
        !props.detail.versions.some(v => v.id === props.initialVersionId && v.action_id === props.detail.action.id)) {
      return <p role="alert">{deliveryCopy[props.locale].missingVersion}</p>
    }
    return <ActionDetailEditor key={`${props.workspaceId}:${props.detail.action.id}:${props.initialVersionId}`} {...props} />
  }
  return <VersionBoundActionDetail key={`${props.workspaceId}:${props.detail.action.id}`} {...props} />
}

function VersionBoundActionDetail(props: ActionDetailClientProps) {
  const router = useRouter()
  const invalid = props.initialVersionId != null && !props.detail.versions.some(version => version.id === props.initialVersionId)
  // Retain only this action/workspace's previously valid editor. An invalid
  // route must neither mount a fallback editor nor discard pending local input.
  const [lastValidProps, setLastValidProps] = useState<ActionDetailClientProps | null>(() => invalid ? null : props)
  if (!invalid && lastValidProps !== props) setLastValidProps(props)
  const editorProps = invalid ? lastValidProps : props
  const text = homeReviewCopy[props.locale]
  const restoreQuery = new URLSearchParams()
  if (editorProps?.initialVersionId != null) restoreQuery.set("version", editorProps.initialVersionId)
  if (editorProps?.studioHandoff) {
    restoreQuery.set("from", "studio")
    if (editorProps.studioReturn) restoreQuery.set("chat", editorProps.studioReturn.conversationId)
  }
  const restoreHref = editorProps ? withLocation(
    `/${editorProps.locale}/owner/${editorProps.workspaceSlug}/actions/${editorProps.detail.action.id}${restoreQuery.size ? `?${restoreQuery}` : ""}`,
    editorProps.location,
  ) : null
  return <>
    {invalid && <section className="section-card" data-testid="invalid-action-version" role="alert">
      <h1>{deliveryCopy[props.locale].missingVersion}</h1>
      <p>{text.missingVersionHelp}</p>
      {restoreHref
        ? <Button type="button" variant="outline" onClick={() => router.replace(restoreHref)}>{text.restoreVersion}</Button>
        : <Button asChild variant="outline"><Link href={withLocation(`/${props.locale}/owner/${props.workspaceSlug}`, props.location)}>{text.returnHome}</Link></Button>}
    </section>}
    {editorProps && <div hidden={invalid} inert={invalid} data-retained-action-editor>
      <ActionDetailEditor {...editorProps} />
    </div>}
  </>
}

/** The action detail: header, the 改稿 → 確認 → 複製文字 path, then evidence and history. Agent run stays in a closed disclosure. */
function ActionDetailEditor(props: ActionDetailClientProps) {
  const ed = useActionEditor(props)
  const {
    ac, action, approval, approvalText, base, delivery, effectiveRole, inScope, locale, location, locationName,
    measurements, offersCopy, offersEnabled, offerStale, offline, provenance, role, router, runs, timezone, workflowLabel,
    workflowState
  } = ed
  if (ed.campaignReview) return (
    <div className="action-detail-page">
      {offline && <p role="alert">{ac.offline.title}</p>}
      <DraftEditorCard ed={ed} />
      <details className="owner-disclosure">
        <summary>{ac.tabs.history}</summary>
        {ed.campaignHistory?.map(row => <p key={row.id}>
          {ed.versionLabel(row.version_no)} · {originLabel(row.origin, locale)} · {approvalText(row.approval_state)} · {formatDateTime(row.created_at, locale, timezone)}
        </p>)}
      </details>
      <ApprovalPanel ed={ed} />
    </div>
  )
  return (
    <div className="action-detail-page">
      <DetailHeader ed={ed} />



      {offline && <div className="offline-banner" role="status"><CloudOff /><div><strong>{ac.offline.title}</strong><span>{ac.offline.body}</span></div><Button variant="outline" onClick={() => { if (navigator.onLine) router.refresh(); else toast.message(ac.toasts.stillOffline) }}>{ac.offline.reconnect}</Button></div>}
      {props.studioHandoff && (
        <div className="permission-banner" role="status" data-testid="studio-handoff-banner">
          <Check />
          <div><strong>{ac.studioHandoff.title}</strong><span>{ac.studioHandoff.body}</span></div>
          <Link href={props.studioReturn
            ? withLocation(`${base}/conversation?chat=${encodeURIComponent(props.studioReturn.conversationId)}`, props.studioReturn.locationSlug)
            : withLocation(`${base}/conversation`, location)}>{ac.studioHandoff.back}</Link>
        </div>
      )}
      {effectiveRole === "viewer" && <RoleNotice kind="viewerAction" locale={locale} />}
      {role === "manager" && !inScope && <RoleNotice kind="outOfScope" locale={locale} />}

      {offerStale && (
        <div className="permission-banner" role="alert" data-testid="offer-stale-banner">
          <AlertTriangle />
          <div><strong>{offersCopy.stale[offerStale]}</strong></div>
          {offersEnabled && <Link href={withLocation(`${base}/actions/new?mode=offer`, location)}>{offersCopy.card.viewOffers}</Link>}
        </div>
      )}

      {action.delivery !== "checklist" && <OwnerSteps locale={locale} index={editorStep(ed)} />}

      <Tabs defaultValue="draft" className="action-detail-tabs">
        <TabsList variant="line" className="detail-tab-list"><TabsTrigger value="draft">{ac.tabs.draft}</TabsTrigger><TabsTrigger value="history">{ac.tabs.history}</TabsTrigger></TabsList>

        <TabsContent value="draft">
          <div className="draft-layout">
            {ed.publishPanel?.singleReview?.canDraft && ed.canEdit && !ed.dirty && !props.embedded &&
              <Suspense fallback={null}><ReviewPilotDraft actionId={action.id} locale={locale} branch={locationName} timezone={timezone}
                onSaved={versionId => {
                  router.replace(withLocation(`${base}/actions/${action.id}?version=${encodeURIComponent(versionId)}`, location))
                  router.refresh()
                }} /></Suspense>}
            <DraftEditorCard ed={ed} />

            <ApprovalPanel ed={ed} />
          </div>
        </TabsContent>

        <TabsContent value="history">
          <HistoryTab ed={ed} />
        </TabsContent>
      </Tabs>

      <details className="owner-disclosure owner-workflow-disclosure">
        <summary>{copy[locale].ownerFocus.workflow}</summary>
        <EvidenceTab action={action} measurements={measurements} locale={locale} timezone={timezone} locationName={locationName} />
        <VersionDetails ed={ed} />
        <VerificationResult ed={ed} />
        <ol className="provenance-chain" aria-label={ac.provenance.aria}>
          {provenance.map((item, index) => <li key={item.label} className={`is-${item.state}`}><span className="provenance-node">{item.state === "complete" ? <Check /> : index + 1}</span><div><strong>{item.label}</strong><small>{item.detail}</small></div></li>)}
        </ol>
        <WorkflowTab action={action} runs={runs} workflowState={workflowState} workflowLabel={workflowLabel} approvalLabel={approvalText(approval)} delivery={delivery} locale={locale} timezone={timezone} />
      </details>

      <ConfirmVersionDialog ed={ed} />
      <StickyApprovalBar ed={ed} />
    </div>
  )
}
