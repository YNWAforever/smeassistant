"use client"

import { useEffect, useLayoutEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { studioCampaignCopy } from "@/lib/copy-studio-campaign"
import type { StudioCampaignInputs } from "@/lib/studio/campaign"
import type { CampaignState } from "@/lib/studio/campaign-state"
import { campaignCharacterLimit } from "@/lib/studio/campaign-length"
import { formatStudioCopy, studioText } from "@/lib/studio/copy"
import type { StudioMessage } from "@/lib/studio/types"
import type { StudioCampaignSelection } from "./campaign-brief"
import { CampaignReply, StudioCampaignCard } from "./campaign-card"
import { useStudioDraft } from "./draft-session"
import { CampaignPrompt } from "./message-bubble"
import { campaignMarker, useCampaignStates } from "./use-campaign-states"
import { useCampaignInputs } from "./use-campaign-inputs"
import { useCampaignSubmission, type CampaignOperations } from "./use-campaign-submission"

type Options = CampaignOperations & {
  confirmChat: (chat: string, signal: AbortSignal) => Promise<boolean>
  messages: StudioMessage[]
  writable: boolean
  enabled: boolean
  initialInputs?: StudioCampaignInputs | null
  navigation: number
  fresh: boolean
  locationSlug: string
  workspaceSlug: string
  focus: () => void
  newBrief: () => void
  sending: boolean
}

function editable(state?: CampaignState) {
  if (!state || state.status === "unavailable" || !state.command || state.canGenerate === false) return
  if (state.status === "ready" ? state.newerWork : state.usagePending || state.status === "changed" || state.status === "pending") return
  return state.command
}

export function useCampaignConversation(options: Options) {
  const { slot, writable, messages, locationSlug, workspaceSlug, focus } = options
  const { locale, conversationId } = slot
  const t = studioCampaignCopy[locale]
  const { session, draft } = useStudioDraft(slot)
  const [editId, setEditId] = useState<string>()
  const submitted = writable ? draft.campaignRequest : undefined
  const status = useCampaignStates(slot, messages, submitted, !options.enabled || (!!submitted && options.sending),
    writable, options.revoke, options.confirmChat)
  const latest = status.states.at(-1)
  const pending = status.states.some(state => state?.status === "pending")
  const flow = useCampaignSubmission(options, session, messages.at(-1)?.seq ?? 0, status.refresh)
  const { existing, busy } = flow
  const notice = flow.notice === "disabled" ? undefined : flow.notice
  const bound = !!draft.brief?.has("new")
  const selector = useCampaignInputs({
    slot, locationSlug, navigation: options.navigation, deniedOperation: flow.deniedOperation, revoke: options.revoke, confirmChat: options.confirmChat,
    initial: notice === "missing" ? undefined : options.initialInputs,
    requested: options.enabled && writable && !busy && !submitted && !status.unavailable && flow.notice !== "disabled" &&
      (bound || notice === "missing" || status.states.some(editable)),
  })
  const unavailable = status.unavailable || selector.unavailable || flow.notice === "disabled"
  const inputs = unavailable ? undefined : selector.inputs
  const unresolved = status.loading || status.disconnected || pending || selector.loading || selector.disconnected
  const locked = options.disabled || !!submitted || !!unresolved || flow.notice === "accountingPending"
  // A failed refinement does not replace the earlier head. It still blocks
  // every generation path for the same action until status confirms settlement.
  const checkTargets = new Map<string, string>()
  for (const row of status.states) {
    if (row && row.status !== "unavailable" && (row.status === "pending" || row.usagePending)) {
      checkTargets.set(row.actionId, row.requestId)
    }
  }
  function canRun(state: CampaignState | undefined) {
    return state && state.status !== "unavailable" && state.canGenerate !== false && !checkTargets.has(state.actionId)
  }
  const blocked = notice === "paused" || notice === "unconfigured" ? notice :
    inputs?.aiStatus !== "ready" ? inputs?.aiStatus : undefined
  const stored = submitted && status.resolve(submitted.command.requestId)
  const inHistory = submitted && status.markers.has(submitted.command.requestId)

  // Only acknowledge the exact request that was sent. Other brief edits,
  // ordinary composer text and selected evidence belong to separate turns.
  useLayoutEffect(() => {
    if (!submitted || !stored || !inHistory) return
    const current = session.read(slot)
    if (current.campaignRequest !== submitted) return
    const brief = new Map(current.brief)
    if (submitted.sourceKey) brief.delete(submitted.sourceKey)
    session.update(slot, {
      campaignRequest: undefined, brief: brief.size ? brief : undefined,
      ...(submitted.refinement && { refinement: undefined }),
    })
  }, [session, slot, submitted, stored, inHistory])

  const editing = editId ? status.resolve(editId) : undefined
  const resume = canRun(editing) ? editable(editing) : undefined
  const refinement = writable && !unavailable && !submitted?.refinement ? draft.refinement : undefined
  const target = refinement && status.resolve(refinement.requestId)
  const denied = target && (target.status === "unavailable" || (target.status !== "changed" && !target.command))
  useEffect(() => {
    if (denied) session.update(slot, { refinement: undefined })
  }, [session, slot, denied])
  const base = target?.status === "ready" && canRun(target) && !target.newerWork && target.command &&
    (target.latestEdit ?? target.version).versionId === refinement?.versionId ? target : undefined
  const canPrepare = writable && !locked && !refinement && !existing

  function prepare({ offer, channel, voice, brief }: StudioCampaignSelection) {
    if (!canPrepare || !inputs || blocked || (editId && !resume)) return
    if (resume && (resume.conversationId !== conversationId || resume.offerId !== offer.id ||
      resume.expectedOfferRevision !== offer.revision || resume.channel !== channel)) return
    const baseVersionId = editing?.status === "ready" ? (editing.latestEdit ?? editing.version).versionId : resume?.baseVersionId ?? null
    flow.submit({
      actionId: resume && editing && editing.status !== "unavailable" ? editing.actionId : undefined,
      sourceKey: resume?.requestId ?? "new",
      command: { offerId: offer.id, expectedOfferRevision: offer.revision, channel, voice, brief, baseVersionId },
    })
    setEditId(undefined)
  }

  function refine() {
    const text = refinement?.text.trim()
    if (!refinement || !text || text.length > 240 || text.includes("\0") || !base?.command || locked || blocked) return
    const limit = campaignCharacterLimit(base.command)
    const goalLimit = campaignCharacterLimit({ brief: base.command.brief })
    flow.submit({ actionId: base.actionId, refinement: true,
      command: { ...base.command, baseVersionId: refinement.versionId, refinement: text,
        inheritedLimit: limit === goalLimit ? undefined : limit ?? null } })
  }

  function card(state: CampaignState) {
    const command = canRun(state) ? editable(state) : undefined
    const selected = state.status === "ready" ? state.latestEdit ?? state.version : undefined
    const canStart = state.status === "changed" ? state.canStartBrief : state.status === "ready" && state.command
    const checkTarget = state.status !== "unavailable" && checkTargets.get(state.actionId) === state.requestId
    return (
      <StudioCampaignCard state={state} locale={locale} workspaceSlug={workspaceSlug} locationSlug={locationSlug}
        disabled={options.readDisabled || !!flow.existing}
        onCheck={checkTarget ? flow.check : undefined}
        onRefresh={status.refresh}
        onNewBrief={canStart && writable && !options.disabled && !existing ? options.newBrief : undefined}
        onRetry={command && state.requestId === latest?.requestId && state.status === "failed" && state.retryable && canPrepare && !blocked ? () => {
          flow.submit({ actionId: state.actionId, command })
        } : undefined}
        onEditBrief={command && inputs && canPrepare ? () => { flow.clear(); setEditId(state.requestId) } : undefined}
        onRefine={command && selected && canPrepare && !blocked ? () => {
          flow.clear()
          setEditId(undefined)
          session.update(slot, { refinement: {
            requestId: state.requestId, versionId: selected.versionId, versionNo: selected.versionNo, text: "",
          } })
          focus()
        } : undefined}
      />
    )
  }
  function turn(message: StudioMessage) {
    const marker = campaignMarker(message, conversationId)
    if (!marker) return
    if (unavailable) return { prompt: t.neutral, reply: card({ status: "unavailable", requestId: marker.requestId }) }
    const row = status.resolve(marker.requestId)
    const command = row && row.status !== "unavailable" ? row.command : undefined
    return {
      prompt: command?.refinement ?? command?.brief.goal ?? t.neutral,
      reply: row ? card(row) : undefined,
    }
  }

  const stale = existing && existing.latest.offerRevision !== existing.campaign.expectedOfferRevision
  const detached = submitted && !inHistory
  const retryMissing = detached && flow.checked === submitted && status.missingRequest &&
    !checkTargets.has(submitted.actionId) && !pending && !unavailable && !status.disconnected
  const disconnected = status.disconnected || selector.disconnected || (detached && stored?.status === "unavailable")
  const check = <div className="studio-campaign-buttons"><Button variant="outline" size="sm" disabled={options.readDisabled}
    onClick={selector.disconnected ? selector.retry : flow.check}>{t.check}</Button></div>
  const open = inputs && !existing && !submitted && !busy && (resume || bound || (options.fresh && !status.markers.size))
  const tail = busy || status.loading || selector.loading ? (
    <>
      {busy?.kind === "pending" && !inHistory && <CampaignPrompt author={studioText(locale).message.you} prompt={busy.prompt} />}
      <CampaignReply locale={locale}><p role="status">{t[busy?.kind ?? "checking"]}</p></CampaignReply>
    </>
  ) : retryMissing ? (
    <CampaignReply locale={locale}>
      <p role="status">{t.notReceived}</p>
      <p className="studio-campaign-note">{t.cost}</p>
      <div className="studio-campaign-buttons">
        <Button size="sm" disabled={options.disabled} onClick={flow.retry}>{t.retry}</Button>
        <Button size="sm" variant="outline" disabled={options.readDisabled} onClick={flow.check}>{t.check}</Button>
      </div>
    </CampaignReply>
  ) : disconnected ? (
    <CampaignReply locale={locale}>
      <p role="status">{t.disconnected}</p>
      {check}
    </CampaignReply>
  ) : detached && stored ? (
    <>{card(stored)}{stored.status !== "pending" && (stored.status === "ready" || stored.status === "unavailable" || !stored.usagePending) && check}</>
  ) : existing ? (
    <CampaignReply locale={locale}>
      <div className="studio-campaign-output">
        <h3>{formatStudioCopy(t.version, { n: existing.latest.versionNo })} · {t[existing.campaign.channel]}</h3>
        <p className="studio-message-text" dir="auto">{stale ? t.previousOffer : existing.latest.body}</p>
        <p className="studio-campaign-note">{t.cost}</p>
        <div className="studio-campaign-buttons">
          <Button disabled={locked} onClick={flow.resume}>{stale ? t.again : formatStudioCopy(t.continueVersion, { n: existing.latest.versionNo })}</Button>
          <Button variant="ghost" onClick={flow.clear}>{t.cancel}</Button>
        </div>
      </div>
    </CampaignReply>
  ) : !open && notice ? <CampaignReply locale={locale}><p role="alert">{t[notice]}</p></CampaignReply> : null

  return {
    turn, tail: unavailable ? !status.markers.size && <CampaignReply locale={locale}><p role="status">{t.missing}</p></CampaignReply> : tail,
    reset() { status.refresh(); flow.clear(); setEditId(undefined) },
    brief: open && inputs && {
      campaign: inputs,
      focusOnOpen: bound && !options.initialInputs,
      resume, disabled: !canPrepare, onPrepare: prepare,
      blocked, notice: notice && !blocked ? t[notice] : undefined,
      onCancel: resume ? () => setEditId(undefined) : undefined,
    },
    refinement: refinement && !denied ? {
      ...refinement, disabled: locked || !base || !!blocked,
      note: target && target.status !== "unavailable" && checkTargets.has(target.actionId) ? t.settling :
        !unresolved && !base ? t.changedWork : blocked ? t[blocked] : null,
      onCancel: () => { session.update(slot, { refinement: undefined }); focus() },
      onChange: (text: string) => session.update(slot, { refinement: { ...refinement, text } }),
      onSend: refine,
    } : undefined,
    pending: !unavailable && (pending || !!submitted) && flow.notice !== "accountingPending",
  }
}
