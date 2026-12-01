"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState } from "react"
import { AlertTriangle, Check, CloudOff, Maximize2, X } from "lucide-react"
import { toast } from "sonner"

import { RoleNotice } from "@/components/states/role-notice"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { copy, homeReviewCopy } from "@/lib/copy"
import { withLocation } from "@/lib/workspace/format"
import { returnToActionQueueHref } from "@/lib/workspace/action-queue-links"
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
import type { ActionDetailClientProps } from "@/components/workspace/action-detail/types"

export type { ActionDetailClientProps, OfferCardData } from "@/components/workspace/action-detail/types"
export { ownerInputPatch } from "@/components/workspace/action-detail/helpers"

export function ActionDetailClient(props: ActionDetailClientProps) {
  return <VersionBoundActionDetail key={`${props.workspaceId}:${props.detail.action.id}`} {...props} />
}

function withSavedVersion(href: string, versionId?: string | null) {
  if (versionId == null) return href
  return `${href}${href.includes("?") ? "&" : "?"}version=${encodeURIComponent(versionId)}`
}

function PanelNavigation({ locale, navigation, versionId }: {
  locale: ActionDetailClientProps["locale"]
  navigation: NonNullable<ActionDetailClientProps["panelNavigation"]>
  versionId?: string | null
}) {
  const text = copy[locale].shell.panel
  const { closeHref, fullHref } = navigation
  return <div className="action-side-panel-bar">
    <Link href={closeHref} scroll={false}><X aria-hidden="true" />{text.close}</Link>
    <Link href={withSavedVersion(fullHref, versionId)}><Maximize2 aria-hidden="true" />{text.fullPage}</Link>
  </div>
}

function editorRestoreHref(props: ActionDetailClientProps): string {
  if (props.panelNavigation) return withSavedVersion(props.panelNavigation.previewHref, props.initialVersionId)

  const query = new URLSearchParams()
  if (props.initialVersionId != null) query.set("version", props.initialVersionId)
  if (props.queueReturn) query.set("queue", props.queueReturn)
  if (props.studioHandoff) {
    query.set("from", "studio")
    if (props.studioReturn) query.set("chat", props.studioReturn.conversationId)
  }
  const base = `/${props.locale}/owner/${props.workspaceSlug}/actions/${props.detail.action.id}`
  return withLocation(`${base}${query.size ? `?${query}` : ""}`, props.location)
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
  const base = `/${props.locale}/owner/${props.workspaceSlug}`
  const Heading = props.embedded ? "h2" : "h1"
  const fallbackHref = props.queueReturn
    ? returnToActionQueueHref(base, props.location, props.queueReturn)
    : withLocation(base, props.location)
  return <>
    {invalid && props.panelNavigation && <PanelNavigation locale={props.locale} navigation={props.panelNavigation} versionId={props.initialVersionId} />}
    {invalid && <section className="section-card" data-testid="invalid-action-version" role="alert">
      <Heading>{text.missingVersion}</Heading>
      <p>{text.missingVersionHelp}</p>
      {editorProps ? <Button type="button" variant="outline" onClick={() => router.replace(editorRestoreHref(editorProps), { scroll: false })}>{text.restoreVersion}</Button>
        : !props.panelNavigation && <Button asChild variant="outline"><Link href={fallbackHref}>{props.queueReturn ? copy[props.locale].action.toolbar.back : text.returnHome}</Link></Button>}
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
  return (
    <div className="action-detail-page">
      {props.panelNavigation && <PanelNavigation locale={locale} navigation={props.panelNavigation} versionId={ed.selectedVersion?.id} />}
      <DetailHeader ed={ed} queueReturn={props.queueReturn} />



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

      <Tabs value={ed.activeTab} onValueChange={ed.setActiveTab} className="action-detail-tabs">
        <TabsList variant="line" className="detail-tab-list"><TabsTrigger value="draft">{ac.tabs.draft}</TabsTrigger><TabsTrigger value="history">{ac.tabs.history}</TabsTrigger></TabsList>

        <TabsContent value="draft">
          <div className="draft-layout">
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
