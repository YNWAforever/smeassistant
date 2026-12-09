import Link from "next/link"
import { useEffect, useId, useRef, useState, type Ref } from "react"
import { Copy, Download, LoaderCircle } from "lucide-react"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { CapabilityBadge, SectionCard } from "@/components/product-ui"
import { GbpPublishCard } from "@/components/workspace/gbp-publish-card"
import { InstagramPublishCard } from "@/components/workspace/instagram-publish-card"
import { fill } from "@/lib/copy-ui"
import { resolveText } from "@/lib/domain"
import { formatDateTime, priorityLabel } from "@/lib/workspace/format"
import { copy } from "@/lib/copy"
import { editorStep } from "./owner-steps"
import { ReviewSheet } from "./review-sheet"
import type { ActionEditor } from "./use-action-editor"

/** Both page and sticky controls open this single exact-version confirmation. */
export function ConfirmVersionDialog({ ed }: { ed: ActionEditor }) {
  const { ac, action, locale, confirmationVersion, confirmPhase, setConfirmPhase, confirmTriggerRef, approveDraft, canApproveCurrent, interruptedApprovalId } = ed
  const titleRef = useRef<HTMLHeadingElement>(null)
  const selectedVersionId = ed.selectedVersion?.id
  useEffect(() => {
    if (confirmPhase !== "closed" || !canApproveCurrent || interruptedApprovalId !== selectedVersionId) return
    const trigger = confirmTriggerRef.current
    if (trigger?.isConnected && !trigger.disabled && trigger.ownerDocument.activeElement === trigger.ownerDocument.body) trigger.focus()
  }, [canApproveCurrent, confirmPhase, confirmTriggerRef, interruptedApprovalId, selectedVersionId])
  if (!confirmationVersion) return null
  const versionName = ed.versionLabel(confirmationVersion.number)
  const versionChanged = confirmationVersion.id !== ed.selectedVersion?.id || confirmationVersion.id !== ed.versions[0]?.id
  return (
    <Dialog open={confirmPhase === "open"} onOpenChange={open => setConfirmPhase(open ? "open" : "closing")}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain"
        onOpenAutoFocus={event => {
          const title = titleRef.current
          if (!title) return
          // Keep the version details in view before focus moves to the actions.
          event.preventDefault()
          title.focus()
        }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          const trigger = confirmTriggerRef.current
          if (trigger?.isConnected && !trigger.disabled && trigger.ownerDocument.activeElement === trigger.ownerDocument.body) trigger.focus()
          setConfirmPhase(phase => phase === "closing" ? "closed" : phase)
        }}>
        <DialogHeader>
          <DialogTitle ref={titleRef} tabIndex={-1}>{ac.approval.dialogTitle}</DialogTitle>
          <DialogDescription>{fill(ac.approval.dialogBody, { version: versionName })}</DialogDescription>
        </DialogHeader>
        <p>{resolveText(action.title, locale)}</p>
        {versionChanged && <p role="alert" className="text-sm text-destructive">{ac.approval.versionChanged}</p>}
        <DialogFooter>
          <DialogClose asChild><Button variant="outline">{ac.approval.keepReviewing}</Button></DialogClose>
          <DialogClose asChild><Button disabled={!canApproveCurrent || versionChanged} onClick={() => void approveDraft(confirmationVersion.id)}>{fill(ac.approval.approve, { version: versionName })}</Button></DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function StepPrimary({ ed, copyButtonRef }: { ed: ActionEditor; copyButtonRef?: Ref<HTMLButtonElement> }) {
  const step = editorStep(ed)
  if (ed.effectiveRole === "viewer") return <Button disabled>{copy[ed.locale].shell.access.askOwnerAction}</Button>
  if (step === 2) return <Button ref={copyButtonRef} disabled={!ed.canDeliver && ed.busy !== "copy"}
    aria-disabled={ed.busy === "copy" || undefined} className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
    aria-describedby={ed.copyInterrupted && ed.activeTab === "draft" ? "copy-interrupted" : undefined}
    onClick={event => void ed.deliver("copy", event.currentTarget)}><Copy /> {ed.ac.delivery.copyText}</Button>
  if (step === 1) return <Button disabled={!ed.canApproveCurrent} onClick={event => ed.openConfirm(event.currentTarget)}>{fill(ed.ac.approval.approve, { version: ed.versionName })}</Button>
  if (ed.changingCaptionPhoto) return null
  return ed.dirty
    ? <Button disabled={!ed.canEdit && ed.busy !== "save"} aria-disabled={ed.busy === "save" || undefined}
        className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
        onClick={event => void ed.saveDraft(event.currentTarget)}>{ed.ac.editor.saveManual}</Button>
    : <Button disabled={!ed.canGenerate || ed.showInputForm} onClick={() => void ed.generate()}>{ed.selectedVersion ? ed.ac.editor.regenerate : ed.ac.editor.generate}</Button>
}

function reviewLine(review: { rating: number | null; excerpt: string }, ratingOnly: string): string {
  const excerpt = review.excerpt.trim()
  if (review.rating === null) return excerpt
  const stars = Math.max(0, Math.min(5, Math.round(review.rating)))
  const rating = `${"★".repeat(stars)}${"☆".repeat(5 - stars)} ${stars}/5`
  return `${rating}\n${excerpt || ratingOnly}`
}

export function ApprovalPanel({ ed }: { ed: ActionEditor }) {
  const { ac, canApprove, dirty, editSelectedVersion, selectedVersion, publishPanel, instagramPublishPanel, locale, allowanceBlocked, base, versionName } = ed
  const { canDeliver, clipboardFailed, confirmPhase, confirmTriggerRef, copyAfterApprovalRef, downloadAfterCopyRef, reviewAfterSaveRef } = ed
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const copyButtonRef = useRef<HTMLButtonElement>(null)
  const downloadButtonRef = useRef<HTMLButtonElement>(null)
  const step = editorStep(ed)
  const versionId = selectedVersion?.id
  useEffect(() => {
    const heading = reviewHeadingRef.current
    const request = reviewAfterSaveRef.current
    if (!canApprove || !heading || !request || request.versionId !== versionId) return
    reviewAfterSaveRef.current = null
    const { activeElement, body } = heading.ownerDocument
    if (activeElement === body || activeElement === request.trigger) {
      heading.scrollIntoView?.({ block: "center" })
      heading.focus({ preventScroll: true })
    }
  }, [canApprove, reviewAfterSaveRef, step, versionId])
  useEffect(() => {
    const button = copyButtonRef.current
    if (confirmPhase !== "closed" || !canDeliver || !button || !versionId || copyAfterApprovalRef.current !== versionId) return
    copyAfterApprovalRef.current = null
    const { activeElement, body } = button.ownerDocument
    if (activeElement === body || activeElement === confirmTriggerRef.current) {
      button.scrollIntoView({ block: "center" })
      button.focus({ preventScroll: true })
    }
  }, [canDeliver, confirmPhase, confirmTriggerRef, copyAfterApprovalRef, step, versionId])
  useEffect(() => {
    const button = downloadButtonRef.current
    const request = downloadAfterCopyRef.current
    if (!canDeliver || !clipboardFailed || !button || !request || request.versionId !== versionId) return
    downloadAfterCopyRef.current = null
    const { activeElement, body } = button.ownerDocument
    if (activeElement === body || activeElement === request.trigger) {
      button.scrollIntoView?.({ block: "center" })
      button.focus({ preventScroll: true })
    }
  }, [canDeliver, clipboardFailed, downloadAfterCopyRef, step, versionId])
  if (ed.checklistSteps || step === 0) return null
  const isReview = ed.action.templateKey === "review-response"
  // The selection is mutable task input, not evidence bound to this version.
  // Resolve the stored keys to the same excerpts the next run will receive; an
  // owner-supplied review is deliberately not merged because it is editor input,
  // not scan evidence stored on the version.
  const selectedReviews = isReview && ed.reviewEvidence
    ? ed.selectedReviews.map((key) => ed.reviewEvidence!.reviews.find((review) => review.key === key)).filter((review) => review !== undefined)
    : []
  const sourceText = isReview
    ? selectedReviews.length > 0
      ? selectedReviews.map((review) => reviewLine(review, ac.approval.ratingOnly)).join("\n\n")
      : ac.approval.sourceAbsent
    : ""
  const connectedGoogle = publishPanel?.enabled && publishPanel.connectionActive
  const connectedInstagram = instagramPublishPanel?.enabled && instagramPublishPanel.connectionActive
  return <div className="approval-panel"><SectionCard className={step === 2 ? "delivery-card" : undefined}>
    {step === 1 && versionId === ed.interruptedApprovalId && <p role="alert" className="text-sm text-destructive">{fill(ac.approval.interrupted, { version: versionName })}</p>}
    {step === 1 ? <ReviewSheet
      headingRef={reviewHeadingRef}
      eyebrow={ac.approval.eyebrow}
      title={resolveText(ed.action.title, locale)}
      versionName={versionName}
      sourceLabel={ac.approval.sourceReview}
      sourceText={sourceText}
      draftLabel={ac.editor.draft}
      draftText={selectedVersion?.body ?? ""}
      note={`${ac.approval.safeDecision} · ${ac.approval.scope}`}
      footer={<>
        <StepPrimary ed={ed} />
        <Button variant="outline" disabled={!canApprove || dirty} onClick={event => editSelectedVersion(event.currentTarget)}>{ac.approval.editDraft}</Button>
        <details className="review-sheet-decision">
          <summary>{ac.approval.requestChanges}</summary>
          <Button variant="ghost" disabled={!canApprove || dirty || ed.approval === "changes_requested"} onClick={() => void ed.setDecision("changes_requested")}>{ac.approval.recordChanges}</Button>
        </details>
      </>}
    /> : <>
      <p>{connectedGoogle
        ? locale === "zh-HK" ? "複製唔會自動貼上；要貼去 Google，請再確認發佈。" : "Copying does not post anything. Confirm publishing separately to post to Google."
        : connectedInstagram
          ? copy[locale].workspace.instagramPublish.deliveryIntro
          : ac.delivery.noConnector}</p>
      {allowanceBlocked && <div role="alert"><strong>{ac.delivery.allowanceTitle}</strong><p>{ac.delivery.allowanceBody}</p><Link href={`${base}/settings/plan`}>{ac.delivery.billing}</Link></div>}
      {/* The only way to revise an approved version used to sit inside the folded
          「點解咁講」 record at the foot of the page, so owners could not find it. Keep
          it beside Copy, where the owner is already looking. */}
      <div className="draft-editor-actions">
        <StepPrimary ed={ed} copyButtonRef={copyButtonRef} />
        <Button variant="outline" disabled={!ed.canEdit} onClick={event => ed.editSelectedVersion(event.currentTarget)}>{ac.ownerSteps.edit}</Button>
      </div>
      {ed.copyInterrupted && <p id="copy-interrupted" role="alert" className="text-sm text-destructive">{fill(ac.delivery.copyInterrupted, { version: versionName })}</p>}
      {ed.clipboardCopied && <p>{fill(ac.delivery.copyConfirmed, { version: versionName })}</p>}
      {clipboardFailed && <DownloadVersionButton ed={ed} label={ac.delivery.exportApproved} ref={downloadButtonRef} />}
      <PublishControls ed={ed} />
    </>}
  </SectionCard></div>
}

/** File output and the less common refusal remain available behind Why. */
export function VersionDetails({ ed }: { ed: ActionEditor }) {
  const { ac } = ed
  return <>
    <p className="action-detail-badges">{resolveText(ed.action.displayPhase, ed.locale)} · {priorityLabel(ed.action.priority, ed.locale)}</p>
    <CapabilityBadge value={ed.action.capability} context="action" />
    {ed.selectedVersion && <div className="approved-state version-approval-record"><strong>{ed.isApprovedCurrent ? fill(ac.approval.approvedTitle, { version: ed.versionName }) : ed.approvalText(ed.approval)}</strong><span>{formatDateTime(ed.selectedVersion.approved_at, ed.locale, ed.timezone)}{ed.selectedVersion.reviewer_comment ? ` · ${ed.selectedVersion.reviewer_comment}` : ""}</span></div>}
    {ed.isApprovedCurrent && ed.selectedVersion && ed.activeTab !== "draft" && <Button variant="ghost" disabled={!ed.canEdit} onClick={event => ed.editSelectedVersion(event.currentTarget)}>{ac.ownerSteps.edit}</Button>}
    {editorStep(ed) !== 2 && ed.selectedVersion && ed.publishPanel?.deliveries.some((row) => row.versionId === ed.selectedVersion!.id) && <PublishControls ed={ed} />}
    {ed.selectedVersion && !ed.isApprovedCurrent && <div className="field-stack"><Label htmlFor="reviewer-comment">{ac.approval.comment}</Label><Textarea id="reviewer-comment" value={ed.comment} onChange={(event) => ed.setComment(event.target.value)} disabled={!ed.canApprove} rows={3} /></div>}
    {ed.selectedVersion && !ed.isApprovedCurrent && <details><summary>{ac.approval.requestChanges}</summary><Button disabled={!ed.canApprove || ed.dirty || ed.approval === "changes_requested"} onClick={() => void ed.setDecision("changes_requested")}>{ac.approval.recordChanges}</Button><details><summary>{ac.approval.reject}</summary><AlertDialog><AlertDialogTrigger asChild><Button variant="ghost" disabled={!ed.canApprove || ed.dirty || ed.approval === "rejected"}>{ac.approval.reject}</Button></AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{ac.approval.rejectTitle}</AlertDialogTitle><AlertDialogDescription>{ac.approval.rejectBody}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{ac.approval.cancel}</AlertDialogCancel><AlertDialogAction onClick={() => void ed.setDecision("rejected")}>{ac.approval.rejectVersion}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog></details></details>}
    {ed.isApprovedCurrent && (
      <DownloadVersionButton ed={ed} label={ed.exported ? ac.delivery.exportAgain : ac.delivery.exportApproved} />
    )}
  </>
}

function DownloadVersionButton({ ed, label, ref }: { ed: ActionEditor; label: string; ref?: Ref<HTMLButtonElement> }) {
  const errorId = useId()
  const [interruptedVersionId, setInterruptedVersionId] = useState<string | null>(null)
  const versionId = ed.selectedVersion?.id
  const interrupted = interruptedVersionId === versionId
  const pending = ed.busy === "export"

  async function download() {
    if (!ed.canDeliver || !versionId) return
    const result = await ed.deliver("export")
    if (result === "download-interrupted") setInterruptedVersionId(versionId)
    if (result === "download-started") setInterruptedVersionId(null)
  }

  return <>
    <Button ref={ref} variant="outline" disabled={!ed.canDeliver && !pending}
      aria-disabled={pending || undefined} aria-describedby={interrupted ? errorId : undefined}
      className="aria-disabled:pointer-events-none aria-disabled:opacity-50" onClick={() => void download()}>
      {pending ? <LoaderCircle /> : <Download />} {label}
    </Button>
    {interrupted && <p id={errorId} role="alert" className="text-sm text-destructive">{fill(ed.ac.delivery.downloadInterrupted, { version: ed.versionName })}</p>}
  </>
}

/** Existing publish receipts/reconciliation survive moving back to an older version. */
function PublishControls({ ed }: { ed: ActionEditor }) {
  const { publishPanel, instagramPublishPanel, selectedVersion, locale, effectiveRole, role, workspaceSlug, timezone, router } = ed
  return (
    <>
      {publishPanel && selectedVersion && (publishPanel.enabled && publishPanel.connectionActive || publishPanel.deliveries.some((row) => row.versionId === selectedVersion.id)) && <GbpPublishCard locale={locale} versionId={selectedVersion.id} versionNo={selectedVersion.version_no} body={selectedVersion.body} approved={ed.isApprovedCurrent} panel={effectiveRole === role ? publishPanel : { ...publishPanel, mayAct: publishPanel.mayAct && effectiveRole !== "viewer", canPublish: publishPanel.canPublish && effectiveRole !== "viewer", canDelete: false }} workspaceSlug={workspaceSlug} timezone={timezone} onChanged={() => router.refresh()} />}
      {instagramPublishPanel && selectedVersion && (instagramPublishPanel.enabled || instagramPublishPanel.deliveries.some((row) => row.versionId === selectedVersion.id)) && <InstagramPublishCard locale={locale} versionId={selectedVersion.id} versionNo={selectedVersion.version_no} body={selectedVersion.body} approved={ed.isApprovedCurrent} panel={effectiveRole === role ? instagramPublishPanel : { ...instagramPublishPanel, mayAct: instagramPublishPanel.mayAct && effectiveRole !== "viewer", canPublish: instagramPublishPanel.canPublish && effectiveRole !== "viewer" }} workspaceSlug={workspaceSlug} timezone={timezone} onChanged={() => router.refresh()} />}
    </>
  )
}
