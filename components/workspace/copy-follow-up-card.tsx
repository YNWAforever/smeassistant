"use client"

import { useRouter } from "next/navigation"
import { useRef, useState, useSyncExternalStore, useTransition, type ReactNode } from "react"
import { toast } from "sonner"
import { useMutationActorArgs } from "@/components/studio/draft-session"
import { Button } from "@/components/ui/button"
import { copy, type PrototypeLocale } from "@/lib/copy"
import { resolveText } from "@/lib/domain"
import type { CampaignPosting, CampaignPostingTarget } from "@/lib/studio/campaign-state"
import { markApplied, recordCopyFollowUp, retractApplied, type ClientResult } from "@/lib/workspace/client"
import { campaignPostingCopy, copyFollowUpCopy, type HomeCopyFollowUp } from "@/lib/workspace/copy-follow-up"
import { subscribeOnline } from "./action-detail/helpers"

type Decision = "posted" | "not_yet" | "later" | "withdraw"
type Target = CampaignPosting | (CampaignPostingTarget & ({ status: "manual" } | { status: "pending"; id: string }))
type Props = {
  actionId: string
  target: Target
  locale: PrototypeLocale
  writable: boolean
  disabled?: boolean
  onRefresh: () => void
} & (
  | { surface: "home"; followUp: HomeCopyFollowUp }
  | { surface: "studio"; channel: "google" | "instagram"; checkLabel?: string }
)

export function CopyFollowUpCard({ followUp, locale, viewer = false, onRefresh }: {
  followUp: HomeCopyFollowUp; locale: PrototypeLocale; viewer?: boolean; onRefresh?: () => void
}) {
  const router = useRouter()
  return <article className="home-v2-followup" data-testid="home-copy-followup">
    <PostingCheck key={followUp.id} surface="home" followUp={followUp} locale={locale}
      actionId={followUp.actionId} writable={!viewer && followUp.canRecord} onRefresh={onRefresh ?? router.refresh}
      target={{ ...followUp, status: "pending", locationName: followUp.locationName ?? null }} />
  </article>
}

/** Withdrawal affects every live owner report, including superseded versions. */
export function WithdrawReports({ locale, disabled, onWithdraw, children }: {
  locale: PrototypeLocale; disabled: boolean; onWithdraw: () => void; children?: ReactNode
}) {
  const [confirming, setConfirming] = useState(false)
  const c = campaignPostingCopy[locale]
  if (!confirming) return <Button variant="outline" size="sm" disabled={disabled}
    onClick={() => setConfirming(true)}>{children ?? c.undo}</Button>
  return <div>
    <p role="alert">{c.confirm}</p>
    <div className="studio-campaign-buttons">
      <Button variant="destructive" disabled={disabled} onClick={() => { setConfirming(false); onWithdraw() }}>{c.withdraw}</Button>
      <Button variant="outline" disabled={disabled} onClick={() => setConfirming(false)}>{c.cancel}</Button>
    </div>
  </div>
}

/** Reminders and explicit reports share the same version-bound writes on both surfaces. */
export function PostingCheck(props: Props) {
  const actor = useMutationActorArgs()
  const { target, actionId, locale, writable, onRefresh } = props
  const { versionId, versionNo, locationName } = target
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true)
  const [busy, setBusy] = useState(false)
  const [checking, startCheck] = useTransition()
  const [feedback, setFeedback] = useState<string>()
  const pending = useRef(false)
  const t = copyFollowUpCopy[locale]
  const campaign = props.surface === "studio" ? props.channel : props.followUp.campaignChannel
  const c = campaignPostingCopy[locale]
  const disabled = props.disabled || busy || checking || !online
  const details = campaign
    ? [locationName || c.all, c[campaign], c.version.replace("{n}", String(versionNo))].join(" · ")
    : props.surface === "home" && `${resolveText(props.followUp.title, locale)} · ${t.body}`

  async function save(decision: Decision): Promise<ClientResult<string | null>> {
    if (decision === "posted") {
      const result = await markApplied(actionId, { output_version_id: versionId }, ...actor)
      if (!result.ok) return result
      // A duplicate may belong to another member. Only a fresh read can say who.
      const mine = result.data?.applicationId && !result.data.alreadyRecorded
      return { ok: true, data: mine ? (campaign ? c.reported : t.saved) : null }
    }
    if (decision === "withdraw") {
      const result = await retractApplied(actionId, ...actor)
      if (!result.ok) return result
      return { ok: true, data: result.data?.retracted > 0 ? c.unknown : null }
    }
    if (target.status !== "pending") return { ok: false, status: 409, error: "follow_up_changed" }
    const result = await recordCopyFollowUp(actionId, { versionId, expectedRecordId: target.id, decision, locale }, ...actor)
    if (!result.ok) return result
    const message = decision === "later" ? t.laterSaved : campaign ? c.dismissed : t.saved
    return { ok: true, data: result.data?.id ? message : null }
  }

  function reconcile() {
    // A refresh may return the same actionable reminder. Only lock it for
    // the duration of the read when the write could not be confirmed.
    pending.current = false
    startCheck(onRefresh)
  }

  async function answer(decision: Decision) {
    if (!writable || disabled || pending.current || !versionId) return
    pending.current = true
    setBusy(true)
    const result = await save(decision)
    setBusy(false)
    if (!result.ok) {
      toast.error(campaign && result.status === 409 ? c.stale : t.failed)
      if ([401, 403, 404, 409].includes(result.status)) reconcile()
      else pending.current = false
      return
    }
    if (!result.data) return reconcile()
    setFeedback(result.data)
    if (home || decision === "later" || decision === "not_yet") toast.success(result.data)
    onRefresh()
  }

  const home = props.surface === "home"
  const actions = home ? "home-v2-next-actions" : "studio-campaign-buttons"
  const check = !home && props.checkLabel && writable &&
    <Button size="sm" variant="ghost" disabled={disabled} onClick={onRefresh}>{props.checkLabel}</Button>
  const post = <Button disabled={disabled} onClick={() => void answer("posted")}>{campaign ? c.posted : t.posted}</Button>
  if (feedback || checking) return <p role="status">{feedback ?? c.stale}</p>
  if (target.status === "pending") {
    if (!home && !writable) return null
    return <>
      {home ? <div className="home-v2-section-head">
        <div><h2>{campaign ? c.title : t.title}</h2><p>{details}</p></div>
      </div> : <div><h3>{c.title}</h3><p className="studio-campaign-note">{details}</p></div>}
      <div className={actions}>{!writable
        ? <Button disabled>{copy[locale].shell.access.askOwnerAction}</Button>
        : <>
          {post}
          <Button variant="outline" disabled={disabled} onClick={() => void answer("not_yet")}>{t.notYet}</Button>
          <Button variant="ghost" disabled={disabled} onClick={() => void answer("later")}>{t.later}</Button>
          {check}
        </>}</div>
    </>
  }
  if (target.status === "posted") return <>
    <div><p role="status">{target.reportedByMe ? c.reported : c.team}</p><p className="studio-campaign-note">{details}</p></div>
    {writable && <div className={actions}>
      <WithdrawReports locale={locale} disabled={disabled} onWithdraw={() => void answer("withdraw")} />
      {check}
    </div>}
  </>
  return <>
    {target.status === "unknown" && <div><p role="status">{c.unknown}</p><p className="studio-campaign-note">{details}</p></div>}
    {writable && (target.status === "manual" || target.canReport) && <details>
      <summary>{c.manual}</summary>
      {target.status !== "unknown" && <p className="studio-campaign-note">{details}</p>}
      <div className={actions}>{post}{check}</div>
    </details>}
  </>
}
