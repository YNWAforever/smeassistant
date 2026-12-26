import Link from "next/link"
import { lazy, Suspense, useEffect, useRef } from "react"
import { Copy, Download, LoaderCircle } from "lucide-react"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { CapabilityBadge, SectionCard } from "@/components/product-ui"
import { InstagramPublishCard } from "@/components/workspace/instagram-publish-card"
import { fill } from "@/lib/copy-ui"
import { resolveText } from "@/lib/domain"
import { formatDateTime, priorityLabel } from "@/lib/workspace/format"
import { copy } from "@/lib/copy"
import { deliveryCopy } from "@/lib/copy-delivery"
import { deliveryMessage } from "./delivery-feedback"
import { editorStep } from "./owner-steps"
import { campaignReviewCopy } from "./campaign-copy"
import { reviewPilotCopy } from "@/lib/copy-review-pilot"
import type { ActionEditor } from "./use-action-editor"

const ReviewPilotApproval = lazy(() => import("./single-review-draft").then(module => ({ default: module.ReviewPilotApproval })))
const GbpPublishCard = lazy(() => import("../gbp-publish-card").then(module => ({ default: module.GbpPublishCard })))

/** Both page and sticky controls open this single exact-version confirmation. */
export function ConfirmVersionDialog({ ed }: { ed: ActionEditor }) {
  const { ac, action, locale, versionName, confirmOpen, setConfirmOpen, approveDraft, canApproveCurrent } = ed
  const version = ed.selectedVersion
  const single = version && ed.publishPanel?.singleReview?.boundVersionId === version.id
  return <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}><DialogContent><DialogHeader>
    <DialogTitle>{ac.approval.dialogTitle}</DialogTitle><DialogDescription>{fill(ac.approval.dialogBody, { version: versionName })}</DialogDescription>
    </DialogHeader><p>{resolveText(action.title, locale)}</p>
    {single && <>
      <Suspense fallback={null}><ReviewPilotApproval key={version.id} versionId={version.id} locale={locale} branch={ed.locationName} timezone={ed.timezone} /></Suspense>
      <Textarea readOnly value={version.body} aria-label={reviewPilotCopy[locale].answer} rows={4} />
    </>}
    <DialogFooter>
    <DialogClose asChild><Button variant="outline">{ac.approval.keepReviewing}</Button></DialogClose>
    <DialogClose asChild><Button disabled={!canApproveCurrent} onClick={() => void approveDraft()}>{fill(ac.approval.approve, { version: versionName })}</Button></DialogClose>
  </DialogFooter></DialogContent></Dialog>
}

export function StepPrimary({ ed }: { ed: ActionEditor }) {
  const step = editorStep(ed)
  if (ed.effectiveRole === "viewer") return <Button disabled>{copy[ed.locale].shell.access.askOwnerAction}</Button>
  if (step === 2) return <Button disabled={!ed.canDeliver} onClick={() => void ed.deliver("copy")}><Copy /> {ed.retryMode === "copy" ? deliveryCopy[ed.locale].retryCopy : ed.ac.delivery.copyText}</Button>
  if (step === 1) return <Button disabled={!ed.canApproveCurrent} onClick={() => ed.setConfirmOpen(true)}>{fill(ed.ac.approval.approve, { version: ed.versionName })}</Button>
  return ed.dirty
    ? <Button disabled={!ed.canEdit} onClick={() => void ed.saveDraft()}>{ed.ac.editor.saveManual}</Button>
    : <Button disabled={!ed.canGenerate || ed.showInputForm} onClick={() => void ed.generate()}>{ed.selectedVersion ? ed.ac.editor.regenerate : ed.ac.editor.generate}</Button>
}

function DownloadVersionButton({ ed }: { ed: ActionEditor }) {
  return <Button variant="outline" disabled={!ed.canDeliver} onClick={() => void ed.deliver("export")}>
    {ed.busy === "export" ? <LoaderCircle /> : <Download />}
    {ed.retryMode === "export" ? deliveryCopy[ed.locale].retryDownload : ed.exported ? ed.ac.delivery.exportAgain : ed.ac.delivery.exportApproved}
  </Button>
}

function DeliveryStatus({ ed }: { ed: ActionEditor }) {
  const { feedback, locale, selectedVersion, busy } = ed
  const status = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (!busy && feedback && feedback.outcome !== "success") status.current?.focus()
  }, [busy, feedback])
  const labels = deliveryCopy[locale]
  const message = feedback ? deliveryMessage(feedback, locale)
    : busy === "copy" || busy === "export" ? labels.checking : null
  if (!message) return null
  return <>
    <p ref={status} tabIndex={-1} role="status">{message}</p>
    {ed.retryMode === "copy" && selectedVersion && <Textarea readOnly aria-label={labels.manual}
      value={selectedVersion.body} onFocus={event => event.currentTarget.select()} />}
  </>
}

export function ApprovalPanel({ ed }: { ed: ActionEditor }) {
  if (ed.campaignReview) return <CampaignApproval ed={ed} />
  const { ac, canApprove, dirty, selectedVersion, setEditingVersionId, publishPanel, instagramPublishPanel, locale, allowanceBlocked, base } = ed
  const step = editorStep(ed)
  if (ed.checklistSteps || step === 0) return null
  const connectedGoogle = publishPanel?.enabled && publishPanel.connectionActive
  const connectedInstagram = instagramPublishPanel?.enabled && instagramPublishPanel.connectionActive
  return <div className="approval-panel"><SectionCard className={step === 2 ? "delivery-card" : undefined}>
    {step === 1 ? <>
      <StepPrimary ed={ed} />
      <Button variant="ghost" disabled={!canApprove || dirty} onClick={() => {
        if (selectedVersion) setEditingVersionId(selectedVersion.id)
      }}>{ac.approval.requestChanges}</Button>
    </> : <>
      <p>{connectedGoogle
        ? publishPanel?.singleReview ? reviewPilotCopy[locale].label : deliveryCopy[locale].google
        : connectedInstagram
          ? copy[locale].workspace.instagramPublish.deliveryIntro
          : ac.delivery.noConnector}</p>
      {allowanceBlocked && <div role="alert"><strong>{ac.delivery.allowanceTitle}</strong><p>{ac.delivery.allowanceBody}</p><Link href={`${base}/settings/plan`}>{ac.delivery.billing}</Link></div>}
      <DeliveryStatus ed={ed} />
      <StepPrimary ed={ed} />
      {(ed.offer || ed.retryMode === "export") && <DownloadVersionButton ed={ed} />}
      <PublishControls ed={ed} />
    </>}
  </SectionCard></div>
}

/** The Studio sheet is already a focus-trapped dialog. Make the version
 * decision here, without opening a second portal outside the sheet. */
function CampaignApproval({ ed }: { ed: ActionEditor }) {
  const { ac, selectedVersion, dirty, isLatest, canEdit, canDeliver, locale } = ed
  if (!selectedVersion || ed.offerStale || ed.conflict) return null
  const t = campaignReviewCopy[locale]
  const editing = ed.editingVersionId === selectedVersion.id
  const approved = ed.isApprovedCurrent
  if (!isLatest && !approved) return null
  return <div className="approval-panel">
    {editing ? <div className="draft-editor-actions">
      <Button disabled={!dirty || !canEdit || !ed.content.trim()} onClick={() => void ed.saveDraft()}>
        {ed.busy === "save" && <LoaderCircle className="animate-spin" />}{ac.editor.saveManual}
      </Button>
      <Button variant="ghost" disabled={dirty || !canEdit} onClick={() => ed.setEditingVersionId(null)}>{ac.approval.cancel}</Button>
    </div> : <>
      {ed.allowanceBlocked && <div role="alert"><strong>{ac.delivery.allowanceTitle}</strong><p>{ac.delivery.allowanceBody}</p></div>}
      <DeliveryStatus ed={ed} />
      {!approved && <p>{t.review}</p>}
      <div className="draft-editor-actions">
        {approved ? <>
          <Button disabled={!canDeliver} onClick={() => void ed.deliver("copy")}><Copy />{ed.retryMode === "copy" ? deliveryCopy[locale].retryCopy : t.copy}</Button>
          <Button variant="outline" disabled={!canDeliver} onClick={() => void ed.deliver("export")}><Download />{ed.retryMode === "export" ? deliveryCopy[locale].retryDownload : t.download}</Button>
        </> : <Button disabled={!ed.canApproveCurrent} onClick={() => void ed.approveDraft()}>
          {fill(t.approve, { n: selectedVersion.version_no })}
        </Button>}
        {isLatest && <Button variant="ghost" disabled={!canEdit} onClick={() => ed.setEditingVersionId(selectedVersion.id)}>
          {t.edit}
        </Button>}
      </div>
    </>}
  </div>
}

/** The version record, change requests and download for other tasks live in the workflow details. */
export function VersionDetails({ ed }: { ed: ActionEditor }) {
  const { ac } = ed
  return <>
    <p className="action-detail-badges">{resolveText(ed.action.displayPhase, ed.locale)} · {priorityLabel(ed.action.priority, ed.locale)}</p>
    <CapabilityBadge value={ed.action.capability} context="action" />
    {ed.selectedVersion && <div className="approved-state version-approval-record"><strong>{ed.isApprovedCurrent ? fill(ac.approval.approvedTitle, { version: ed.versionName }) : ed.approvalText(ed.approval)}</strong><span>{formatDateTime(ed.selectedVersion.approved_at, ed.locale, ed.timezone)}{ed.selectedVersion.reviewer_comment ? ` · ${ed.selectedVersion.reviewer_comment}` : ""}</span></div>}
    {ed.isApprovedCurrent && ed.selectedVersion && <Button variant="ghost" disabled={!ed.canEdit} onClick={() => ed.setEditingVersionId(ed.selectedVersion!.id)}>{ac.ownerSteps.edit}</Button>}
    {editorStep(ed) !== 2 && ed.selectedVersion && ed.publishPanel?.deliveries.some((row) => row.versionId === ed.selectedVersion!.id) && <PublishControls ed={ed} />}
    {ed.selectedVersion && !ed.isApprovedCurrent && <div className="field-stack"><Label htmlFor="reviewer-comment">{ac.approval.comment}</Label><Textarea id="reviewer-comment" value={ed.comment} onChange={(event) => ed.setComment(event.target.value)} disabled={!ed.canApprove} rows={3} /></div>}
    {ed.selectedVersion && !ed.isApprovedCurrent && <details><summary>{ac.approval.requestChanges}</summary><Button disabled={!ed.canApprove || ed.dirty || ed.approval === "changes_requested"} onClick={() => void ed.setDecision("changes_requested")}>{deliveryCopy[ed.locale].changes}</Button><details><summary>{ac.approval.reject}</summary><AlertDialog><AlertDialogTrigger asChild><Button variant="ghost" disabled={!ed.canApprove || ed.dirty || ed.approval === "rejected"}>{ac.approval.reject}</Button></AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{ac.approval.rejectTitle}</AlertDialogTitle><AlertDialogDescription>{ac.approval.rejectBody}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{ac.approval.cancel}</AlertDialogCancel><AlertDialogAction onClick={() => void ed.setDecision("rejected")}>{ac.approval.rejectVersion}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog></details></details>}
    {ed.isApprovedCurrent && ((!ed.offer && ed.retryMode !== "export") || ed.checklistSteps || editorStep(ed) !== 2) && <DownloadVersionButton ed={ed} />}
  </>
}

/** Existing publish receipts/reconciliation survive moving back to an older version. */
function PublishControls({ ed }: { ed: ActionEditor }) {
  const { publishPanel, instagramPublishPanel, selectedVersion, locale, effectiveRole, role, workspaceSlug, timezone, router } = ed
  return (
    <>
      {publishPanel && selectedVersion && (publishPanel.enabled && publishPanel.connectionActive || publishPanel.deliveries.some((row) => row.versionId === selectedVersion.id)) && <Suspense fallback={null}><GbpPublishCard locale={locale} versionId={selectedVersion.id} versionNo={selectedVersion.version_no} body={selectedVersion.body} approved={ed.isApprovedCurrent} panel={effectiveRole === role ? publishPanel : { ...publishPanel, mayAct: publishPanel.mayAct && effectiveRole !== "viewer", canPublish: publishPanel.canPublish && effectiveRole !== "viewer", canDelete: false }} workspaceSlug={workspaceSlug} timezone={timezone} onChanged={() => router.refresh()} /></Suspense>}
      {instagramPublishPanel && selectedVersion && (instagramPublishPanel.enabled || instagramPublishPanel.deliveries.some((row) => row.versionId === selectedVersion.id)) && <InstagramPublishCard locale={locale} versionId={selectedVersion.id} versionNo={selectedVersion.version_no} body={selectedVersion.body} approved={ed.isApprovedCurrent} panel={effectiveRole === role ? instagramPublishPanel : { ...instagramPublishPanel, mayAct: instagramPublishPanel.mayAct && effectiveRole !== "viewer", canPublish: instagramPublishPanel.canPublish && effectiveRole !== "viewer" }} workspaceSlug={workspaceSlug} timezone={timezone} onChanged={() => router.refresh()} />}
    </>
  )
}
