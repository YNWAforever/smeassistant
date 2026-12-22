import { recordCopyFollowUp } from "@/lib/workspace/client"
import { copyFollowUpCopy } from "@/lib/workspace/copy-follow-up"
import { toast } from "sonner"

import type { DemoAssistantRunResponse } from "@/lib/pocket-assistant/contracts"
import { beginClipboardWrite, copyToClipboard, downloadText } from "@/lib/download"
import { approveVersion, decideVersion, exportVersion, markApplied as markAppliedRequest, retractApplied as retractAppliedRequest, runAction, saveAssistantVersion, saveBrandFacts, saveVersion, updateAction, type ClientResult } from "@/lib/workspace/client"
import { t } from "@/lib/i18n"
import { fill } from "@/lib/copy-ui"
import { aiBudgetRefusal } from "@/lib/budgets/messages"
import { runErrorLabel } from "@/lib/assistant/draft-failure"
import { isOfferStaleCode } from "@/lib/workspace/offer-format"
import { buildExportText } from "@/lib/workspace/format"
import { ownerInputPatch } from "@/components/workspace/action-detail/helpers"
import { campaignReviewCopy } from "./campaign-copy"
import type { EditorState } from "@/components/workspace/action-detail/use-action-editor"

/**
 * The editor's mutations. Each reads the state of the render it was created in,
 * exactly as the closures inside the component did, and goes through the
 * workspace routes, which re-check role, scope and state server-side.
 */
export function createEditorActions(state: EditorState) {
  const {
    ac, action, actor, altText, answersNotInProfile, applied, canApprove, savedAnswers, setInputValues, workspaceId, canApproveCurrent, canDeliver, canEdit, canGenerate, checklistSteps, comment,
    conflict, content, dirty, inputValues, locale, mutationPending, neededKeys, needsRunReconciliation, offersCopy,
    reviewEvidence, router, saveBeforeGenerationMessage, scanInputCopy, selectedReviews, selectedVersion,
    setAllowanceBlocked, setAltText, setBusy, setComment, setComparing, setConflict, setContent, setFactsNeeded,
    setLastRunError, setNeedsRunReconciliation, setOfferRefusal, setPendingSelect, setSaveFailed, setSelectedReviews,
    setVersionId, versionId, versionName, versions, campaignReview, reviewActions
  } = state

  /** Shows why a request failed and returns the owner-facing text, or null when nothing needs keeping on the page. */
  function failureToast<T>(result: Extract<ClientResult<T>, { ok: false }>): string | null {
    if (campaignReview && [401, 403, 404].includes(result.status)) {
      reviewActions?.onRevoked?.()
      router.refresh()
      return null
    }
    if (result.status === 409 && result.error === "offer_conflict") {
      if (campaignReview) state.setOfferConflict(true)
      else toast.error(campaignReviewCopy[locale].conflict)
      return null
    }
    // P3.5a: named before the generic 429, which means "too many requests".
    const budgetRefusal = aiBudgetRefusal(locale, result.status, result.error)
    // P4.1: approve/export refuse a draft whose offer changed, ended or was archived. Plain copy, never the code.
    if (result.status === 409 && isOfferStaleCode(result.error)) { setOfferRefusal(result.error); toast.error(offersCopy.stale[result.error]); return null }
    // F-14: a second click while the first draft is still being written. Nothing was charged; show the live run.
    if (result.status === 409 && result.error === "run_in_progress") {
      toast.message(ac.toasts.runInProgress)
      router.refresh()
      return null
    }
    if (result.status === 409 && result.error === "provider_usage_pending") {
      setNeedsRunReconciliation(true)
      toast.message(ac.toasts.usagePending)
      return null
    }
    let message: string
    if (result.error === "offline" || result.error === "network") message = ac.toasts.unreachable
    else if (budgetRefusal) message = budgetRefusal
    else if (result.status === 403) message = ac.toasts.forbidden
    else if (result.status === 429) message = ac.toasts.tooMany
    else if (result.error === "agent_unavailable") message = ac.toasts.agentUnavailable
    // 503 before any run row exists: say the drafting service is down, not "try again".
    else if (result.error === "provider_unconfigured") message = runErrorLabel(locale, result.error)
    // P3.5b: never a raw error code in front of an owner.
    else message = ac.toasts.failed
    toast.error(message)
    return message
  }

  async function generate(extraInputs?: Record<string, unknown>) {
    if (dirty) { toast.error(saveBeforeGenerationMessage); return }
    if (mutationPending.current || needsRunReconciliation || (!canGenerate && !extraInputs)) return
    mutationPending.current = true
    setBusy("run")
    setLastRunError(null)
    const result = await runAction(action.id, extraInputs ? { inputs: extraInputs } : {}, ...actor)
    mutationPending.current = false
    setBusy(null)
    if (!result.ok) {
      // A lost response can follow a completed run. Read the server's current
      // draft/run first rather than spending another model request blindly.
      const lostResponse = result.error === "network" || result.status >= 500
      if (lostResponse) setNeedsRunReconciliation(true)
      const message = failureToast(result)
      // A refused draft keeps its reason on the page; a toast alone fades before
      // the owner reads it (QA re-test, 2026-12-12).
      if (message && !lostResponse) setLastRunError(message)
      return
    }
    if (result.data.factsNeeded?.length) {
      setFactsNeeded(result.data.factsNeeded)
      toast.message(ac.toasts.factsNeeded)
      router.refresh()
      return
    }
    // This settled run did not request facts. Previously fulfilled requests
    // must not keep the input form open or disable a safe explicit retry.
    setFactsNeeded(null)
    if (result.data.state === "failed") {
      if (result.data.usagePending) setNeedsRunReconciliation(true)
      setLastRunError(result.data.error ?? "failed")
      toast.error(result.data.usagePending
        ? ac.toasts.runUnconfirmed
        : ac.toasts.runFailed)
      router.refresh()
      return
    }
    if (result.data.versionId) setPendingSelect(result.data.versionId)
    toast.success(result.data.versionNo ? fill(ac.toasts.versionCreated, { n: result.data.versionNo }) : ac.toasts.runCompleted)
    router.refresh()
  }

  /** Reopens the answers form with what was saved, so the owner can change it (QA F-09). */
  function editAnswers() {
    if (!canEdit || !savedAnswers.length) return
    setInputValues((prev) => ({ ...prev, ...Object.fromEntries(savedAnswers.map((answer) => [answer.key, answer.value])) }))
    setFactsNeeded(savedAnswers.map((answer) => answer.key))
  }

  /**
   * Adds this task's saved answers to the shop profile, so other tasks and Ask
   * Kinnso stop asking (QA F-04). Owner only, as Business settings are; the
   * server re-checks the role and writes a normal brand revision.
   */
  async function saveAnswersToProfile() {
    if (!canEdit || !answersNotInProfile.length) return
    setBusy("profile")
    const result = await saveBrandFacts(workspaceId, Object.fromEntries(answersNotInProfile.map((answer) => [answer.factKey, answer.value])))
    setBusy(null)
    if (!result.ok) {
      if (result.status === 409 && result.error === "brand_facts_full") toast.error(ac.editor.profileFullToast)
      else if (result.status === 409 && result.error === "brand_profile_unset") { toast.error(ac.editor.profileSetupFirst); router.refresh() }
      else failureToast(result)
      return
    }
    toast.success(ac.editor.savedToProfileToast)
    router.refresh()
  }

  async function submitInputs() {
    if (dirty && !checklistSteps) { toast.error(saveBeforeGenerationMessage); return }
    if (!canEdit) return
    const { provided, runInputs } = ownerInputPatch(neededKeys, inputValues)
    const missing = neededKeys.filter((key) => provided[key] === undefined)
    if (missing.length) {
      toast.error(ac.toasts.fillAll)
      return
    }
    setBusy("inputs")
    const patched = await updateAction(action.id, { provided_inputs: provided }, ...actor)
    setBusy(null)
    if (!patched.ok) return failureToast(patched)
    // A checklist template has no agent to hand these to. Calling generate()
    // here is exactly what made the input form dead-end on 409.
    if (checklistSteps) {
      toast.success(ac.toasts.checklistSaved)
      router.refresh()
      return
    }
    toast.message(ac.toasts.inputsRecorded)
    await generate({ ...provided, ...runInputs })
  }

  /**
   * The owner's assertion that this action is live in the world. This is a
   * self-report and the product says so: nothing here verifies it, and the
   * next comparable scan is what observes the result. It consumes no delivery
   * allowance and creates no version.
   *
   * It replaces the old checklist-only `markChecklistDone`, which patched
   * action_state='completed' directly. That state is now a consequence of the
   * assertion, set by the route in the same transaction, so there is exactly
   * one owner control and one record of what was claimed. The control is
   * offered for drafted actions too, where it carries the approved version the
   * owner published -- an unapproved draft is never sent, because the route
   * rejects it with 409 version_not_applicable.
   */
  async function markApplied() {
    if (!state.canMarkApplied || mutationPending.current) return
    mutationPending.current = true
    setBusy("applied")
    const { assertionVersionId } = state
    const result = await markAppliedRequest(action.id, assertionVersionId ? { output_version_id: assertionVersionId } : {}, ...actor)
    mutationPending.current = false
    setBusy(null)
    if (!result.ok) {
      if (selectedVersion?.campaign && [401, 403, 404, 409].includes(result.status)) router.refresh()
      return failureToast(result)
    }
    toast.success(t(locale, "applied.markedToast"))
    router.refresh()
  }

  async function retractApplied() {
    if (!canEdit || !applied || mutationPending.current) return
    mutationPending.current = true
    setBusy("applied")
    try {
      const result = await retractAppliedRequest(action.id, ...actor)
      if (!result.ok) return failureToast(result)
      toast.success(t(locale, "applied.retractedToast"))
      router.refresh()
    } finally {
      mutationPending.current = false
      setBusy(null)
    }
  }

  /**
   * The optional owner addition next to the scanned reviews. Deliberately not
   * submitInputs(): that one is all-or-nothing over every missing key, and here
   * nothing is missing -- this is one extra review the scan did not capture.
   */
  /**
   * P2.2 "selected-review replies". Only keys travel: the server rebuilds the
   * review text from stored evidence and re-applies the same filter, so this
   * can narrow what the agent receives but never introduce anything.
   *
   * The last selected review cannot be unchecked. An empty selection means
   * "all of them" to the server -- correct as a fallback for a stale stored
   * choice, but as a deliberate act it would silently do the opposite of what
   * the empty checkboxes appear to say.
   */
  async function toggleReview(key: string, include: boolean) {
    if (!canEdit || !reviewEvidence) return
    const next = include ? [...selectedReviews, key] : selectedReviews.filter((k) => k !== key)
    if (next.length === 0) { toast.error(scanInputCopy.keepOne); return }
    const previous = selectedReviews
    setSelectedReviews(next)
    setBusy("inputs")
    const patched = await updateAction(action.id, { provided_inputs: { selected_reviews: next } }, ...actor)
    setBusy(null)
    if (!patched.ok) { setSelectedReviews(previous); return failureToast(patched) }
  }

  async function addOwnerReviewNote() {
    if (dirty) { toast.error(saveBeforeGenerationMessage); return }
    if (!canEdit) return
    const value = (inputValues.reviews_without_response ?? "").trim()
    if (!value) return
    setBusy("inputs")
    const patched = await updateAction(action.id, { provided_inputs: { reviews_without_response: value } }, ...actor)
    setBusy(null)
    if (!patched.ok) return failureToast(patched)
    toast.message(ac.toasts.ownerReviewRecorded)
    await generate({ reviews_without_response: value })
  }

  async function saveDraft() {
    if (!canEdit || mutationPending.current) return
    if (campaignReview && (!selectedVersion || !state.isLatest || state.offerStale)) return
    if (conflict) { toast.error(ac.toasts.conflict); return }
    if (!dirty) { toast.message(ac.toasts.nothingToSave); return }
    if (!content.trim()) { toast.error(ac.toasts.emptyVersion); return }
    mutationPending.current = true
    setBusy("save")
    setSaveFailed(false)
    const result = await saveVersion(action.id, {
      body: content, base_version_id: selectedVersion?.id ?? null,
      ...(!campaignReview && { alt_text: altText || undefined }),
    }, ...actor)
    if (campaignReview && !state.reviewActive.current) return
    mutationPending.current = false
    setBusy(null)
    if (!result.ok) {
      setSaveFailed(true)
      if (result.status === 409 && result.error === "version_conflict") { setConflict(true); return }
      return failureToast(result)
    }
    setPendingSelect(result.data.versionId)
    toast.success(fill(ac.toasts.savedAs, { n: result.data.versionNo }))
    if (campaignReview && reviewActions) reviewActions.onSaved(result.data.versionId)
    else router.refresh()
  }

  /**
   * "Create a new version" from the Visibility Operator (§3.8): the assistant
   * never writes; the artifact body goes through the same versions route as a
   * manual save, based on the selected version, then the server tree refreshes.
   */
  async function createAssistantVersion(run: DemoAssistantRunResponse) {
    if (dirty) { toast.error(saveBeforeGenerationMessage); return { ok: false as const } }
    if (!canEdit || mutationPending.current) {
      toast.error(ac.toasts.cannotCreateVersion)
      return { ok: false as const }
    }
    // Only the run id travels. The body is read from the run the server
    // persisted, so the version is recorded as agent-authored rather than
    // arriving here as text this component would have posted as the member's.
    if (!run.draftRunId) { toast.error(ac.toasts.draftNotSaved); return { ok: false as const } }
    mutationPending.current = true
    setBusy("save")
    setSaveFailed(false)
    const result = await saveAssistantVersion(action.id, { assistant_run_id: run.draftRunId, base_version_id: selectedVersion?.id ?? null }, ...actor)
    mutationPending.current = false
    setBusy(null)
    if (!result.ok) {
      setSaveFailed(true)
      if (result.status === 409 && result.error === "version_conflict") setConflict(true)
      else failureToast(result)
      return { ok: false as const }
    }
    setPendingSelect(result.data.versionId)
    toast.success(fill(ac.toasts.savedAs, { n: result.data.versionNo }))
    router.refresh()
    return { ok: true as const, versionNo: result.data.versionNo }
  }

  function loadLatest() {
    setComparing(true)
    router.refresh()
  }

  function resolveConflict(keepEdits: boolean) {
    const latest = versions[0]
    if (!latest || latest.id === versionId) return
    setVersionId(latest.id)
    if (!keepEdits) {
      setContent(latest.body)
      setAltText(latest.alt_text ?? "")
    }
    setConflict(false)
    setComparing(false)
    setSaveFailed(false)
  }

  async function approveDraft() {
    if (mutationPending.current) return
    if (!canApproveCurrent || !selectedVersion) { toast.error(ac.toasts.saveBeforeApprove); return }
    mutationPending.current = true
    setBusy("approve")
    const result = await approveVersion(selectedVersion.id, comment.trim() || undefined, ...actor)
    if (campaignReview && !state.reviewActive.current) return
    mutationPending.current = false
    setBusy(null)
    if (!result.ok) {
      if (result.error === "version_closed") {
        toast.error(ac.toasts.versionClosed)
        if (campaignReview) { setConflict(true); router.refresh() }
      }
      else failureToast(result)
      return
    }
    toast.success(result.data.idempotent ? fill(ac.toasts.alreadyApproved, { version: versionName }) : fill(ac.toasts.approved, { version: versionName }))
    setComment("")
    router.refresh()
  }

  async function setDecision(decision: "changes_requested" | "rejected") {
    if (!canApprove || dirty || !selectedVersion) return
    setBusy("decide")
    const result = await decideVersion(selectedVersion.id, decision, comment.trim() || undefined, ...actor)
    setBusy(null)
    if (!result.ok) return failureToast(result)
    toast.message(decision === "changes_requested" ? ac.toasts.changesRequested : ac.toasts.rejected)
    setComment("")
    router.refresh()
  }

  async function deliver(mode: "export" | "copy") {
    if (mutationPending.current) return
    if (!canDeliver || !selectedVersion) { toast.error(ac.toasts.onlyApproved); return }
    mutationPending.current = true
    setBusy(mode)
    if (campaignReview) state.setCampaignReceipt(null)
    try {
      await deliverVersion(mode, selectedVersion)
    } finally {
      mutationPending.current = false
      setBusy(null)
    }
  }

  async function deliverVersion(mode: "export" | "copy", selectedVersion: NonNullable<EditorState["selectedVersion"]>) {
    const receiptRequest = exportVersion(selectedVersion.id, mode, ...actor).catch(() =>
      ({ ok: false, error: "invalid_receipt", status: 0 } as const))
    const active = () => !campaignReview || state.reviewActive.current
    // Start on the click stack. Never hand the clipboard a stale or refused draft.
    const pendingCopy = mode === "copy" ? beginClipboardWrite(
      receiptRequest.then(receipt => receipt.ok && active() ? selectedVersion.body : null)
    ) : undefined
    const result = await receiptRequest
    const copyApproved = async () => {
      if (pendingCopy && await pendingCopy) return true
      return result.ok && active() && copyToClipboard(selectedVersion.body)
    }
    // Access or the selected review may have changed during the server read.
    if (campaignReview && !state.reviewActive.current) return
    if (!result.ok && (result.error === "invalid_receipt" || result.error === "network")) {
      const message = campaignReviewCopy[locale].receiptUnknown
      if (campaignReview) state.setCampaignReceipt(message)
      else toast.error(message)
      return
    }
    // Full tasks retain their Markdown export. Studio sheets download plain text.
    const download = () => {
      const name = `${action.templateKey}-v${selectedVersion.version_no}`
      if (campaignReview) return downloadText(`${name}.txt`, selectedVersion.body)
      // Preserve implementation instructions and acceptance criteria for legacy tasks.
      const text = buildExportText({
        body: selectedVersion.body, altText: selectedVersion.alt_text, templateKey: action.templateKey,
        acceptanceCriteria: selectedVersion.acceptanceCriteria, locale,
      })
      downloadText(`${name}.md`, text, "text/markdown;charset=utf-8")
    }
    if (result.ok && (campaignReview || selectedVersion.campaign === "pilot")) {
      // The server receipt is authoritative even if the device refuses access.
      // Keep both controls locked through the device operation and reminder.
      const t = campaignReviewCopy[locale]
      const { counted, usage } = result.data
      const total = usage.allowance === null ? usage.approved_deliveries : `${usage.approved_deliveries} / ${usage.allowance}`
      const receipt = `${counted ? t.counted : t.repeat} ${t.usage} ${total}`
      let initiated = false
      try {
        if (mode === "copy") initiated = await copyApproved()
        else {
          download()
          initiated = true
        }
      } catch {
        // A browser can reject the blob or the synthetic download click.
      }
      if (campaignReview && !state.reviewActive.current) return
      const outcome = initiated ? (mode === "copy" ? t.copied : t.started) : (mode === "copy" ? t.copyFailed : t.downloadFailed)
      const message = `${outcome} ${receipt}`
      if (campaignReview) state.setCampaignReceipt(message)
      else if (initiated) toast.success(message)
      else toast.error(message)
      if (initiated) {
        const reminder = await recordCopyFollowUp(action.id, { versionId: selectedVersion.id, decision: "pending", mode, locale }, ...actor)
        if (campaignReview && !state.reviewActive.current) return
        // A prior posting report permanently retires this version's automatic reminder, even after withdrawal.
        const retired = !reminder.ok && reminder.status === 409 && reminder.error === "follow_up_changed"
        if (!reminder.ok && !retired) {
          if (!campaignReview) toast.message(t.reminderFailed)
          else if ([401, 403, 404].includes(reminder.status)) reviewActions?.onRevoked?.()
          else state.setCampaignReceipt(`${message} · ${t.reminderFailed}`)
        }
      }
      setAllowanceBlocked(null)
      router.refresh()
      return
    }
    if (!result.ok) {
      if (result.error === "allowance_exceeded") { setAllowanceBlocked({ approvedDeliveries: null, allowance: null }); return }
      if (result.error === "not_approved") {
        toast.error(ac.toasts.notApproved)
        if (campaignReview) { setConflict(true); router.refresh() }
      }
      else failureToast(result)
      return
    }
    setAllowanceBlocked(null)
    if (mode === "export") {
      download()
    } else {
      const copied = await copyApproved()
      if (!copied) {
        toast.error(ac.toasts.clipboard)
        // The delivery is recorded either way. A first copy still says usage went
        // up; a repeat must not then claim "Approved text copied" over the error.
        router.refresh(); return
      }
      const followUp = await recordCopyFollowUp(action.id, { versionId: selectedVersion.id, decision: "pending", locale }, ...actor)
      if (!followUp.ok) toast.message(copyFollowUpCopy[locale].unavailable)
    }
    toast.success(result.data.counted ? ac.toasts.counted : (mode === "copy" ? ac.toasts.copiedAgain : ac.toasts.exportedAgain))
    router.refresh()
  }

  return {
    generate, submitInputs, editAnswers, saveAnswersToProfile, markApplied, retractApplied, toggleReview, addOwnerReviewNote, saveDraft,
    createAssistantVersion, loadLatest, resolveConflict, approveDraft, setDecision, deliver
  }
}
