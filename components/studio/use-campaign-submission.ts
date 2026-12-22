"use client"

import { useRef, useState } from "react"
import { createStudioConversation, newStudioTurnId } from "@/lib/studio/client"
import type { CampaignCommand, StudioConversation } from "@/lib/studio/types"
import { createPromotions, runAction, type CreatePromotionsResult } from "@/lib/workspace/client"
import type { DraftSlot, StudioDraft, useStudioDraft } from "./draft-session"

export type CampaignOperations = {
  slot: DraftSlot
  disabled: boolean
  readDisabled: boolean
  begin: () => number
  current: (operation: number) => boolean
  setSending: (sending: boolean) => void
  bind: (conversation: StudioConversation) => void
  history: (chat: string, afterSeq: number, operation: number) => Promise<boolean>
  revoke: () => void
}
type Submission = {
  command: Omit<CampaignCommand, "conversationId" | "requestId">
  actionId?: string
  sourceKey?: string
  refinement?: boolean
}
type Existing = {
  actionId: string
  campaign: CampaignCommand
  latest: NonNullable<CreatePromotionsResult["actions"][number]["latestVersion"]>
}
type Busy = { kind: "pending"; prompt: string } | { kind: "checking" }
type Notice = "paused" | "unconfigured" | "accountingPending" | "changedWork" | "busy" | "settling" | "offline" | "limit" | "failed" | "missing" | "disabled"

export function useCampaignSubmission(
  ops: CampaignOperations, session: ReturnType<typeof useStudioDraft>["session"],
  afterSeq: number, refresh: () => void,
) {
  const { slot, current, revoke } = ops
  const { workspaceId, locationId, conversationId } = slot
  const actor = { userId: slot.userId, revoke }
  const [busy, setBusy] = useState<Busy>()
  const [notice, setNotice] = useState<Notice>()
  const [deniedOperation, setDeniedOperation] = useState(0)
  const [checked, setChecked] = useState<StudioDraft["campaignRequest"]>()
  const [existing, setExisting] = useState<Existing>()
  const lock = useRef(false)

  function clear() {
    setNotice(undefined)
    setChecked(undefined)
    setExisting(undefined)
  }
  async function perform(mode: Busy, work: (op: number) => Promise<void>) {
    if (lock.current || (mode.kind === "checking" ? ops.readDisabled : ops.disabled)) return
    lock.current = true
    const operation = ops.begin()
    ops.setSending(true)
    setBusy(mode)
    clear()
    try {
      await work(operation)
    } finally {
      lock.current = false
      if (current(operation)) {
        ops.setSending(false)
        setBusy(undefined)
      }
    }
  }
  function refused(result: { error: string; status: number }) {
    if ([401, 403, 404].includes(result.status)) return revoke()
    switch (result.error) {
      case "ai_paused": return setNotice("paused")
      case "provider_unconfigured": return setNotice("unconfigured")
      case "offer_changed": case "version_conflict": case "request_conflict": return setNotice("changedWork")
      case "conversation_busy": case "run_in_progress": return setNotice("busy")
      case "provider_usage_pending": return setNotice("settling")
      case "ai_accounting_pending": return setNotice("accountingPending")
      case "offline": case "network": return setNotice("offline")
      default: setNotice(result.status === 429 ? "limit" : "failed")
    }
  }
  function check() {
    if (!conversationId) return
    void perform({ kind: "checking" }, async op => {
      const request = session.read(slot).campaignRequest
      const read = await ops.history(conversationId, request?.afterSeq ?? afterSeq, op)
      if (!current(op)) return
      if (read && request && request === session.read(slot).campaignRequest) setChecked(request)
      refresh()
    })
  }
  function retry() {
    if (!checked || checked !== session.read(slot).campaignRequest || checked.command.conversationId !== conversationId) return
    const { command } = checked
    void perform({ kind: "pending", prompt: command.refinement ?? command.brief.goal }, op => send(op, checked))
  }
  function run(op: number, actionId: string, campaign: CampaignCommand, sourceKey?: string, refinement?: boolean) {
    // Freeze the actual submission, including the inspected base, separately
    // from later edits or chat text. Only an explicit retry can resend it.
    const command = Object.freeze({ ...campaign, brief: Object.freeze({ ...campaign.brief }) })
    return send(op, { actionId, command, afterSeq, sourceKey, refinement })
  }
  async function send(op: number, request: NonNullable<StudioDraft["campaignRequest"]>) {
    const { actionId, command: campaign } = request
    const target = { ...slot, conversationId: campaign.conversationId }
    session.update(target, { campaignRequest: request })
    // The owner may have declined to discard a previous draft at the slot cap.
    if (session.read(target).campaignRequest !== request) return
    const result = await runAction(actionId, { campaign }, actor)
    if (!current(op)) return
    if (!result.ok && [401, 403].includes(result.status)) return revoke()
    // A transport failure, unreadable success, or unclassified server error
    // can follow a committed write. Only a definite refusal unlocks Submit.
    const rejected = !result.ok && (result.error === "offline" || result.error === "ai_paused" ||
      result.error === "provider_unconfigured" || (result.status >= 400 && result.status < 500))
    if (rejected) {
      session.update(target, { campaignRequest: undefined })
      if (result.status === 404) setNotice("disabled")
      else refused(result)
    }
    if (!result.ok && result.error === "ai_accounting_pending") setNotice("accountingPending")
    await ops.history(campaign.conversationId, request.afterSeq, op)
    if (current(op)) refresh()
  }
  function submit({ command, actionId, sourceKey, refinement }: Submission) {
    if (session.read(slot).campaignRequest) return
    void perform({ kind: "pending", prompt: command.refinement ?? command.brief.goal }, async op => {
      const requestId = newStudioTurnId()
      if (!requestId) return setNotice("failed")
      let chat = conversationId
      if (!chat) {
        if (actionId) return
        const opened = await createStudioConversation(workspaceId, locationId, undefined, slot.userId)
        if (!current(op)) return
        if (!opened.ok) return refused(opened)
        if (opened.data.locationId !== locationId || opened.data.status !== "active" || opened.data.accessRole !== "owner") return revoke()
        ops.bind(opened.data)
        chat = opened.data.id
      }
      const campaign = { ...command, requestId, conversationId: chat }
      if (actionId) return run(op, actionId, campaign, sourceKey, refinement)
      const { offerId, channel, expectedOfferRevision } = campaign
      const response = await createPromotions(offerId, [channel], { conversationId: chat, expectedOfferRevision }, actor)
      if (!current(op)) return
      if (!response.ok) {
        if (response.error === "actor_changed") return revoke()
        if (response.status === 404) {
          setNotice("disabled")
          await ops.history(chat, afterSeq, op)
          return
        }
        // A reusable version can belong to a different, archived chat.
        // Recheck this chat's inputs before deciding that its scope was lost.
        if (response.status === 403) {
          setDeniedOperation(op)
          return setNotice("missing")
        }
        refused(response)
        if (response.status === 409) await ops.history(chat, afterSeq, op)
        return
      }
      const actions = response.data?.actions
      const action = actions?.length === 1 ? actions[0] : undefined
      if (!action?.actionId || action.channel !== channel || typeof action.created !== "boolean") return setNotice("failed")
      const latest = action.latestVersion
      if (latest) {
        if (!latest.versionId || !Number.isSafeInteger(latest.versionNo) ||
          (latest.offerRevision === expectedOfferRevision && typeof latest.body !== "string")) return setNotice("failed")
        setExisting({ actionId: action.actionId, latest, campaign: { ...campaign, baseVersionId: latest.versionId } })
        return
      }
      await run(op, action.actionId, campaign, sourceKey)
    })
  }
  function resume() {
    if (!existing || existing.campaign.conversationId !== conversationId || session.read(slot).campaignRequest) return
    void perform({ kind: "pending", prompt: existing.campaign.brief.goal }, op => run(op, existing.actionId, existing.campaign, "new"))
  }
  return { busy, notice, deniedOperation, existing, clear, check, checked, retry, resume, submit }
}
