import { useRouter } from "next/navigation"
import { useRef, useState, useSyncExternalStore } from "react"
import { toast } from "sonner"

import { copy } from "@/lib/copy"
import { OPEN_ACTION_STATES, resolveText } from "@/lib/domain"
import { t } from "@/lib/i18n"
import { fill } from "@/lib/copy-ui"
import { offerStaleKind, type OfferStaleKind } from "@/lib/workspace/offer-format"
import { formatDateTime, stateLabel } from "@/lib/workspace/format"
import type { VersionRow } from "@/lib/workspace/queries-pages"
import { clientHydrated, serverHydrated, subscribeHydration, subscribeOnline } from "@/components/workspace/action-detail/helpers"
import { sourceLabel } from "@/lib/workspace/source-label"
import { actionVerificationView } from "@/lib/workspace/action-verification"
import { EMPTY_OWNER_CHECK, ownerCheckNextStep } from "@/lib/workspace/owner-review-check"
import { createEditorActions } from "@/components/workspace/action-detail/editor-actions"
import type { ActionDetailClientProps, Busy } from "@/components/workspace/action-detail/types"

/**
 * The action editor's state and everything derived from it, read during render.
 * Versions arrive from the server; the editor re-points itself after a refresh
 * without losing unsaved local text (see the render-phase adjustments below).
 */
function useEditorState({ locale, workspaceSlug, workspaceId, timezone, role, inScope, location, detail, auditRows, locations, approvedAssets, offer = null, latestVersionOfferRevision = null, offersEnabled = false, initialVersionId = null, initialCaptionPhotoId, publishPanel = null, instagramPublishPanel = null, ownerCheck = EMPTY_OWNER_CHECK, ownerCheckIdentity, embedded = false, studioHref = null }: ActionDetailClientProps) {
  const ac = copy[locale].action
  const router = useRouter()
  const base = `/${locale}/owner/${workspaceSlug}`
  const { action, versions, runs, measurements, scanInputs, businessContext, faqQuestions } = detail
  // The reviews the draft will actually use, resolved from the same stored
  // evidence the agent reads. When this is set the owner is shown the reviews
  // rather than a blank textarea asking them to retype what was collected.
  const reviewEvidence = scanInputs.find((entry) => entry.key === "reviews_without_response") ?? null
  const scanInputCopy = copy[locale].workspace.scanInputs
  const inputs = copy[locale].workspace.inputs
  // P2.3 item 11: replaces the generic "Owner fact N" label with the actual
  // customer question this fact answers, and prefills a brand fact already on
  // file so the owner is not asked to retype it.
  const faqQuestionByKey = new Map<string, (typeof faqQuestions)[number]>(faqQuestions.map((q) => [q.key, q]))
  const social = action.templateKey === "social-post"
  /**
   * P2.1 item 6 / P2.2 item 12. `gbp-profile-fix` and `ig-highlights` have no
   * agent, so every control that led to runAction() returned 409
   * agent_unavailable -- these two templates had no completion path at all.
   * The owner does the work in the other product and records it here.
   */
  const checklistCopy = copy[locale].workspace.checklist
  const checklistSteps = action.delivery === "checklist" ? copy[locale].workspace.checklistSteps[action.templateKey] ?? null : null
  /** Only these two delivery modes have an agent behind them. `null` (a row naming a template this build dropped) fails closed. */
  const agentBacked = action.delivery === "export" || action.delivery === "export_copy"
  /**
   * A live owner assertion that this action is out in the world. It is not
   * `actionState === "completed"`: completion is the consequence the assertion
   * route writes, and reading it back as the control's state would light the
   * button up for a `completed` row that carries no assertion at all.
   */
  const applied = action.applied
  const appliedOn = formatDateTime(action.appliedOn, locale, timezone, "date")
  const verified = action.verified
  const verifiedOn = formatDateTime(action.verifiedOn, locale, timezone, "date")
  const hydrated = useSyncExternalStore(subscribeHydration, clientHydrated, serverHydrated)
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true)
  const offline = !online

  const effectiveRole = role
  // A `?version=` link lands on that version; the render-time re-selection below only runs when the
  // version list changes, so it never undoes this initial choice.
  const [initialVersion] = useState(() => versions.find((v) => v.id === initialVersionId) ?? versions[0])
  const [versionId, setVersionId] = useState<string | null>(initialVersion?.id ?? null)
  const [content, setContent] = useState(initialVersion?.body ?? "")
  const [altText, setAltText] = useState(initialVersion?.alt_text ?? "")
  const [activeTab, setActiveTab] = useState("draft")
  const [editingVersionId, setEditingVersionId] = useState<string | null>(null)
  const draftTextFocusRef = useRef<{ versionId: string; trigger: HTMLButtonElement } | null>(null)
  const [captionInputTarget, setCaptionInputTarget] = useState<{ versionId: string | null } | null>(null)
  const [confirmPhase, setConfirmPhase] = useState<"closed" | "open" | "closing">("closed")
  const [confirmationVersion, setConfirmationVersion] = useState<{ id: string; number: number } | null>(null)
  const [interruptedApprovalId, setInterruptedApprovalId] = useState<string | null>(null)
  const confirmTriggerRef = useRef<HTMLButtonElement | null>(null)
  const copyAfterApprovalRef = useRef<string | null>(null)
  const [comment, setComment] = useState("")
  const [busy, setBusy] = useState<Busy>(null)
  const mutationPending = useRef(false)
  const [conflict, setConflict] = useState(false)
  const [comparing, setComparing] = useState(false)
  const comparisonTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [saveState, setSaveState] = useState<"failed" | "unconfirmed" | null>(null)
  const [allowanceBlocked, setAllowanceBlocked] = useState<{ approvedDeliveries: number | null; allowance: number | null } | null>(null)
  const [clipboardResult, setClipboardResult] = useState<{ versionId: string; copied: boolean } | null>(null)
  const [interruptedCopyVersionId, setInterruptedCopyVersionId] = useState<string | null>(null)
  const downloadAfterCopyRef = useRef<{ versionId: string; trigger: HTMLButtonElement } | null>(null)
  const [factsNeeded, setFactsNeeded] = useState<string[] | null>(null)
  const [inputSaveInterrupted, setInputSaveInterrupted] = useState(false)
  const [inputValues, setInputValues] = useState<Record<string, string>>((): Record<string, string> => {
    if (!social || !inScope || role === "viewer" || versions.length || action.actionState !== "needs_input" || !action.missingInputs.includes("asset_or_text_only") || detail.captionPhotoUnavailable) return {}
    const source = detail.savedCaptionSource
    if (source?.kind === "text_only") return { asset_or_text_only: "text_only", alt_text: "" }
    const photoId = source?.kind === "photo" ? source.id : initialCaptionPhotoId
    const photo = approvedAssets.find(asset => asset.id === photoId)
    const description = source?.kind === "photo" ? source.description : photo?.altText
    return photo ? { asset_or_text_only: photo.id, alt_text: description ?? "" } : {}
  })
  const [localRunError, setLastRunError] = useState<string | null>(null)
  const [localRunReconciliation, setNeedsRunReconciliation] = useState(false)
  // A 409 from approve/export names the reason the moment it happens; the derived reason below catches it on load.
  const [offerRefusal, setOfferRefusal] = useState<OfferStaleKind | null>(null)
  const [pendingSelect, setPendingSelect] = useState<string | null>(null)
  const reviewAfterSaveRef = useRef<{ versionId: string; trigger: HTMLButtonElement } | null>(null)
  const captionFocusRef = useRef<(
    { target: "draft"; versionId: string } | { target: "picker"; photoId: string } | { target: "reconcile" }
  ) & { form: HTMLFormElement } | null>(null)
  // Seeded from the server-resolved effective selection, so the boxes always
  // match what the next draft will actually use.
  const [selectedReviews, setSelectedReviews] = useState<string[]>(reviewEvidence?.selected ?? [])

  // Versions arrive from the server; after router.refresh() re-point the editor
  // at the version we just created, or at the newest one if the selected one
  // vanished. Done during render (React's "adjust state on prop change"), so
  // unsaved local text survives an unrelated refresh.
  const versionsKey = versions.map((v) => v.id).join(",")
  const [seenVersionsKey, setSeenVersionsKey] = useState(versionsKey)
  // A refresh can arrive before the mutation response supplies pendingSelect.
  // Reconcile that response against an already-present row as well.
  const pendingVersion = versions.find((v) => v.id === pendingSelect)
  if (seenVersionsKey !== versionsKey || pendingVersion) {
    setSeenVersionsKey(versionsKey)
    const checkingFirstSave = versionId === null && content.trim().length > 0 && (busy === "save" || saveState === "unconfirmed" || comparing)
    const target = pendingVersion?.id ?? (checkingFirstSave || versions.some(v => v.id === versionId) ? null : versions[0]?.id ?? null)
    if (target) {
      const next = versions.find((v) => v.id === target)!
      setVersionId(next.id)
      setContent(next.body)
      setAltText(next.alt_text ?? "")
      setPendingSelect(null)
      if (pendingVersion) {
        setConflict(false)
        setComparing(false)
        setSaveState(null)
      }
    }
  }

  // Computed before the render-phase resync blocks below: the `?version=`
  // link calls `selectVersion`, whose unsaved-changes refusal reads `dirty`.
  // Reading it after those blocks threw "Cannot access 'dirty' before
  // initialization" when `?version=` changed on the mounted page.
  const selectedVersion: VersionRow | null = versions.find((item) => item.id === versionId) ?? null
  const dirty = selectedVersion ? content !== selectedVersion.body || altText !== (selectedVersion.alt_text ?? "") : content.trim().length > 0

  // A "Continue here" link to another version of this same action only changes `?version=`; the App
  // Router keeps this component mounted, so the prop changing is the signal. Same path as a manual
  // version pick (selectVersion); an id that is not among the versions changes nothing.
  const [seenInitialVersionId, setSeenInitialVersionId] = useState(initialVersionId)
  if (seenInitialVersionId !== initialVersionId) {
    setSeenInitialVersionId(initialVersionId)
    if (initialVersionId) selectVersion(initialVersionId)
  }

  // A refusal read off a 409 describes the offer and drafts as they were when it happened. Once either
  // changes (a new draft, or the offer edited, confirmed, extended or archived) it is out of date, and
  // the derived reason takes over.
  const offerKey = `${versionsKey}|${offer ? `${offer.revision}|${offer.status}|${offer.expired}` : ""}`
  const [seenOfferKey, setSeenOfferKey] = useState(offerKey)
  if (seenOfferKey !== offerKey) {
    setSeenOfferKey(offerKey)
    if (offerRefusal) setOfferRefusal(null)
  }

  const guardrailFlags = selectedVersion?.guardrails ?? []
  // "Not checked" and "checked, clean" are different facts and must not share
  // a badge.
  const guardrailBadge = guardrailFlags.length > 0
    ? fill(ac.guardrailBadge.flagged, { n: guardrailFlags.length })
    : selectedVersion?.checked
      ? ac.guardrailBadge.checked
      : ac.guardrailBadge.notChecked
  const offersCopy = copy[locale].workspace.offers
  // Judged against the selected version's recorded revision: approve and export act on that row,
  // and the server checks that row's revision (an older approved version can be stale while the latest is not).
  const offerStale: OfferStaleKind | null = offerRefusal ?? (offer ? offerStaleKind(offer, { hasVersion: versions.length > 0, recordedRevision: selectedVersion ? selectedVersion.offerRevision : latestVersionOfferRevision }) : null)
  const approval = selectedVersion?.approval_state ?? null
  const delivery = selectedVersion?.delivery_state ?? "not_requested"
  // P4.6: delivery_state can read publishing/published/cancelled now, and an
  // export of a published version keeps 'published', so "was it exported" is
  // first_exported_at (the 'exported' state stays a fallback for older rows).
  const exported = Boolean(selectedVersion?.first_exported_at) || selectedVersion?.delivery_state === "exported"
  const saveBeforeGenerationMessage = t(locale, "editor.saveBeforeGeneration")
  const versionLabel = (no: number) => fill(ac.versionLabel, { n: no })
  const versionName = selectedVersion ? versionLabel(selectedVersion.version_no) : ac.noVersion
  const approvalText = (state: VersionRow["approval_state"] | null) => (state ? stateLabel(state, locale) : ac.noVersion)
  const canAssert = inScope && effectiveRole !== "viewer"
  const canEdit = hydrated && !offline && inScope && effectiveRole !== "viewer" && busy === null && pendingSelect === null
  const canApprove = canEdit && selectedVersion !== null
  const isApprovedCurrent = approval === "approved" && !dirty
  // While the stale-offer banner shows, the server refuses approve and export; the controls say so too.
  const canApproveCurrent = canApprove && !dirty && !conflict && selectedVersion?.id === versions[0]?.id && approval !== "rejected" && approval !== "superseded" && approval !== "approved" && offerStale === null
  const canDeliver = isApprovedCurrent && canApprove && offerStale === null
  const latestRun = runs[0]
  const needsRunReconciliation = localRunReconciliation || Boolean(latestRun?.usage_pending)
  const runStateKey = latestRun?.state
  const showStoredFailure = versions.length === 0 && runStateKey === "failed" && busy === null && pendingSelect === null && !needsRunReconciliation
  const lastRunError = localRunError ?? (showStoredFailure ? latestRun?.error ?? ac.toasts.runFailed : null)
  // R3: the offer is bound by the action's offer_id column, so the owner is never asked for it.
  const missingInputs = (factsNeeded ?? (action.actionState === "needs_input" ? action.missingInputs : [])).filter((key) => key !== "offer_id")
  const changingCaptionPhoto = social && captionInputTarget?.versionId === (selectedVersion?.id ?? null)
  const needsReplacementPhoto = social && detail.captionPhotoUnavailable === true && (
    action.actionState === "needs_input" || versions.length === 0 && OPEN_ACTION_STATES.includes(action.actionState)
  )
  const neededKeys = changingCaptionPhoto || needsReplacementPhoto || (social && factsNeeded?.includes("asset_or_text_only"))
    ? [...new Set(["asset_or_text_only", "alt_text", ...missingInputs])]
    : missingInputs
  const showInputForm = neededKeys.length > 0 && effectiveRole !== "viewer" && inScope
  const canGenerate = canEdit && !dirty && !needsRunReconciliation && agentBacked && action.capability !== "Requires connection" && runStateKey !== "running" && runStateKey !== "queued"
  const canSubmitInputs = canEdit && (Boolean(checklistSteps) || !dirty) && (!social || canGenerate)
  const relatedAudit = auditRows.slice(0, 12)

  const provenance = [
    { label: ac.provenance.scanEvidence, state: "complete", detail: `${sourceLabel(action.evidence.source, locale)} · ${formatDateTime(action.evidence.observedAt, locale, timezone)}` },
    { label: ac.provenance.finding, state: "complete", detail: resolveText(action.evidence.detail, locale) },
    { label: ac.provenance.action, state: "complete", detail: ac.provenance.priorityRecorded },
    {
      label: ac.provenance.agentInput,
      state: neededKeys.length ? "pending" : "complete",
      detail: neededKeys.length
        ? fill(ac.provenance.inputsMissing, { n: neededKeys.length })
        : reviewEvidence
          // Name the source, so "ready" is never mistaken for "the owner typed it".
          ? `${scanInputCopy.fromScan} · ${reviewEvidence.available}`
          : ac.provenance.inputsReady,
    },
    { label: ac.provenance.run, state: runStateKey === "succeeded" ? "complete" : latestRun ? "active" : "pending", detail: latestRun ? stateLabel(latestRun.state, locale) : ac.provenance.notRun },
    { label: ac.provenance.outputVersion, state: selectedVersion ? "active" : "pending", detail: versionName },
    { label: ac.provenance.approval, state: isApprovedCurrent ? "complete" : "pending", detail: dirty ? ac.provenance.unsaved : approvalText(approval) },
    { label: ac.provenance.export, state: exported ? "complete" : "pending", detail: exported ? ac.provenance.exportRecorded : ac.provenance.exportAfterApproval },
    { label: ac.provenance.measurement, state: action.measurementState === "measured" ? "complete" : "pending", detail: stateLabel(action.measurementState, locale) },
  ] as const

  function editSelectedVersion(trigger: HTMLButtonElement) {
    if (!selectedVersion || !canEdit) return
    draftTextFocusRef.current = { versionId: selectedVersion.id, trigger }
    setEditingVersionId(selectedVersion.id)
    setActiveTab("draft")
  }

  function openConfirm(trigger: HTMLButtonElement) {
    if (!canApproveCurrent || !selectedVersion) return
    confirmTriggerRef.current = trigger
    copyAfterApprovalRef.current = null
    setConfirmationVersion({ id: selectedVersion.id, number: selectedVersion.version_no })
    setConfirmPhase("open")
  }

  function openCaptionInputs() {
    if (!canGenerate) return
    const source = selectedVersion ? undefined : detail.savedCaptionSource
    const photo = source?.kind === "photo" && approvedAssets.some(asset => asset.id === source.id) ? source : null
    setInputValues(prev => ({
      ...prev,
      asset_or_text_only: source?.kind === "text_only" ? "text_only" : photo?.id ?? "",
      alt_text: photo?.description ?? "",
    }))
    setCaptionInputTarget({ versionId: selectedVersion?.id ?? null })
  }

  function closeCaptionInputs() {
    setCaptionInputTarget(null)
    setInputSaveInterrupted(false)
  }

  function selectVersion(nextId: string) {
    const next = versions.find((item) => item.id === nextId)
    if (!next || next.id === versionId) return
    if (dirty) {
      toast.error(t(locale, "editor.saveManualEditsBeforeVersionChange"))
      return
    }
    setVersionId(next.id)
    setContent(next.body)
    setAltText(next.alt_text ?? "")
    closeCaptionInputs()
    setConflict(false)
  }
  const workflowState = runStateKey ?? null
  const workflowLabel = workflowState ? stateLabel(workflowState, locale) : ac.provenance.notRun
  const locationName = resolveText(action.location.name, locale) || locations.find((l) => l.slug === location)?.name || ""
  const verificationCopy = copy[locale].workspace.verification
  const verification = actionVerificationView(action, workspaceId, auditRows)
  const currentOwnerCheck = ownerCheck.records.find(row => row.versionId === selectedVersion?.id)
  const ownerNext = action.templateKey === "review-response" && selectedVersion && !ownerCheck.unavailable
    ? !ownerCheck.appliedVersionIds.includes(selectedVersion.id)
      ? resolveText(ownerCheckNextStep("not_applied"), locale)
      : currentOwnerCheck ? resolveText(ownerCheckNextStep(currentOwnerCheck.decision), locale) : null
    : null
  const verificationNext = action.verified ? verificationCopy.verifiedNext
    : ownerNext ?? (verification.unsupported ? verificationCopy.googleNext
    : verification.outcome === "source_unavailable" || verification.outcome === "not_verifiable"
      ? verificationCopy.retryNext : verificationCopy.scanNext)
  const showVerification = action.applied || action.verified ||
    versions.some((version) => version.first_exported_at) || verification.checkedAt !== null ||
    action.templateKey === "review-response" && ownerCheck.records.length > 0


  return {
    ac, action, allowanceBlocked, altText, applied, appliedOn, approval, approvalText, approvedAssets, base,
    businessContext, busy, canApprove, canApproveCurrent, canAssert, canDeliver, canEdit, canGenerate, canSubmitInputs, captionFocusRef, changingCaptionPhoto, checklistCopy,
    checklistSteps, clipboardCopied: clipboardResult?.copied === true && clipboardResult.versionId === selectedVersion?.id,
    clipboardFailed: clipboardResult?.copied === false && clipboardResult.versionId === selectedVersion?.id,
    copyInterrupted: interruptedCopyVersionId === selectedVersion?.id, setInterruptedCopyVersionId,
    comment, comparing, comparisonTriggerRef, conflict, content, delivery, dirty, downloadAfterCopyRef, effectiveRole, embedded, exported,
    activeTab, setActiveTab, draftTextFocusRef, editSelectedVersion, editingVersionId, setEditingVersionId,
    confirmationVersion, confirmPhase, setConfirmPhase, openConfirm, confirmTriggerRef, copyAfterApprovalRef,
    interruptedApprovalId, setInterruptedApprovalId,
    faqQuestionByKey, guardrailBadge, guardrailFlags, hydrated, inputs, inputSaveInterrupted, inputValues, inScope, isApprovedCurrent,
    lastRunError, locale, location, locationName, measurements, mutationPending, neededKeys, needsReplacementPhoto, needsRunReconciliation, offer,
    offersCopy, offersEnabled, offerStale, offline, ownerCheck, ownerCheckIdentity, pendingSelect, provenance,
    publishPanel, instagramPublishPanel, relatedAudit, reviewAfterSaveRef, reviewEvidence, role, router, runs, saveBeforeGenerationMessage, saveState,
    savedCaptionSource: detail.savedCaptionSource,
    scanInputCopy, selectedReviews, selectedVersion, selectVersion, setAllowanceBlocked, setAltText, setBusy, setComment,
    openCaptionInputs, closeCaptionInputs, setClipboardResult, setComparing, setConflict, setContent, setFactsNeeded, setInputSaveInterrupted, setInputValues, setLastRunError, setNeedsRunReconciliation,
    setOfferRefusal, setPendingSelect, setSaveState, setSelectedReviews, setVersionId, showInputForm,
    showVerification, social, timezone, verification, verificationCopy, verificationNext, verified, verifiedOn, versionId,
    studioHref, versionLabel, versionName, versions, workflowLabel, workflowState, workspaceId, workspaceSlug
  }
}

export type EditorState = ReturnType<typeof useEditorState>

/** State plus the mutations that act on it, for the action detail's sections. */
export function useActionEditor(props: ActionDetailClientProps) {
  const state = useEditorState(props)
  return { ...state, ...createEditorActions(state) }
}

export type ActionEditor = ReturnType<typeof useActionEditor>
