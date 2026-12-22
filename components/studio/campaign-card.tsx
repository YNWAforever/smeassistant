"use client"

import Link from "next/link"
import { Pencil, RotateCw } from "lucide-react"
import type { ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { campaignReviewCopy } from "@/components/workspace/action-detail/campaign-copy"
import { PostingCheck } from "@/components/workspace/copy-follow-up-card"
import type { PrototypeLocale } from "@/lib/copy"
import { campaignCharacterLimit } from "@/lib/studio/campaign-length"
import { studioCampaignCopy } from "@/lib/copy-studio-campaign"
import type { CampaignState, CampaignVersion } from "@/lib/studio/campaign-state"
import { formatStudioCopy, studioText } from "@/lib/studio/copy"
import { ownerNotes } from "@/lib/workspace/guardrail-text"
import { withLocation } from "@/lib/workspace/format"
import "./campaign.css"

type CardProps = {
  state: CampaignState
  locale: PrototypeLocale
  workspaceSlug: string
  locationSlug: string
  disabled?: boolean
  onCheck?: () => void
  onRefresh: () => void
  onRetry?: () => void
  onRefine?: () => void
  onEditBrief?: () => void
  onNewBrief?: () => void
}

export function CampaignReply({ locale, requestId, children }: {
  locale: PrototypeLocale; requestId?: string; children: ReactNode
}) {
  const name = studioText(locale).message.assistant
  return (
    <article className="studio-message studio-message-assistant studio-campaign-reply" aria-label={name}
      id={requestId && `studio-campaign-${requestId}`} tabIndex={-1}>
      <header className="studio-message-head"><span className="studio-message-role">{name}</span></header>
      <div className="studio-message-parts">{children}</div>
    </article>
  )
}

function Wording({ version, locale }: { version: CampaignVersion; locale: PrototypeLocale }) {
  return (
    <>
      <p className="studio-message-text" dir="auto">{version.body}</p>
      {version.warnings.length > 0 && (
        <section className="studio-warnings" aria-label={studioText(locale).message.warnings}>
          <ul>{ownerNotes(version.warnings, locale).map(text => <li key={text} dir="auto">{text}</li>)}</ul>
        </section>
      )}
    </>
  )
}

export function StudioCampaignCard({
  state, locale, workspaceSlug, locationSlug, disabled, onCheck, onRefresh, onRefine, onRetry, onEditBrief, onNewBrief,
}: CardProps) {
  const t = studioCampaignCopy[locale]
  const root = `/${locale}/owner/${workspaceSlug}`
  const actions = root + "/actions"
  const editBrief = onEditBrief && (
    <Button size="sm" variant="ghost" disabled={disabled} onClick={onEditBrief}>{t.editBrief}</Button>
  )
  if (state.status === "unavailable") return (
    <CampaignReply locale={locale} requestId={state.requestId}><p role="status">{t.missing}</p></CampaignReply>
  )

  const { command, requestId } = state
  const checkButton = onCheck && <Button size="sm" variant="outline" disabled={disabled} onClick={onCheck}>
    <RotateCw aria-hidden="true" />{t.check}
  </Button>
  const newBrief = onNewBrief && <Button size="sm" variant="ghost" disabled={disabled} onClick={onNewBrief}>{t.newBrief}</Button>
  if (state.status !== "ready") {
    const check = state.status === "pending" || state.usagePending
    const unresolvedFailure = state.status === "failed" && state.usagePending
    const task = unresolvedFailure && command && withLocation(
      `${actions}/${state.actionId}${command.baseVersionId ? `?version=${encodeURIComponent(command.baseVersionId)}` : ""}`,
      locationSlug,
    )
    const missedLimit = state.inputHint === "campaign_too_long"
    const changed = missedLimit ? t.previousLong : state.inputHint === "no_model_output" ? t.previousEmpty :
      state.inputHint === "offer_conflict" ? t.previousConflict : t.changedWork
    const message = unresolvedFailure ? t.failedUnresolved :
      state.status === "changed" ? changed : state.status === "pending" ? t.pending :
      state.usagePending ? t.settling : state.inputHint ? t[state.inputHint] : state.status === "needs_input" ? t.needsInput : t.failed
    const retry = state.status === "failed" && !check && command && state.canGenerate !== false && state.retryable && onRetry
    return (
      <CampaignReply locale={locale} requestId={requestId}>
        <p role="status">{message}</p>
        {retry && <p className="studio-campaign-note">{t.cost}</p>}
        <div className="studio-campaign-buttons">
          {check && checkButton}
          {task && <Link prefetch={false} href={task}>{campaignReviewCopy[locale].task}</Link>}
          {retry && <Button size="sm" variant="outline" disabled={disabled} onClick={onRetry}>{t.retry}</Button>}
          {command && !check && state.canGenerate !== false && state.status !== "changed" && editBrief}
          {state.status === "changed" && state.canStartBrief && newBrief}
          {state.inputHint === "offer_change_required" && <Link prefetch={false} href={withLocation(actions + "/new?mode=offer", locationSlug)}>{t.openOffers}</Link>}
          {state.status === "changed" && <Link prefetch={false} href={withLocation(actions, locationSlug)}>{t.tasks}</Link>}
        </div>
      </CampaignReply>
    )
  }

  const { newerWork } = state
  const selected = state.latestEdit ?? state.version
  const { posting, manualPosting, earlierReports = [] } = state
  const limit = command && campaignCharacterLimit(command)
  const awaitingAnswer = selected.approval === "approved" && posting?.status === "pending" && posting.versionId === selected.versionId
  const showPosting = posting && (command || posting.status === "posted" || posting.status === "unknown")
  const checkLabel = state.usagePending && onCheck ? undefined : t.check
  const canRevise = command && !newerWork && !state.usagePending && state.canGenerate !== false
  function reviewLink(version: CampaignVersion, edit = false) {
    if (!command) return null
    const query = new URLSearchParams({ location: locationSlug, chat: command.conversationId, review: requestId, version: version.versionId })
    return (
      <Button asChild size="sm" variant={newerWork || awaitingAnswer || edit || version !== selected ? "outline" : "default"}>
        <Link prefetch={false} scroll={false} href={`${root}/conversation?${query}`}>
          {edit ? <><Pencil aria-hidden="true" />{t.edit}</> : formatStudioCopy(t.reviewVersion, { n: version.versionNo })}
        </Link>
      </Button>
    )
  }
  return (
    <CampaignReply locale={locale} requestId={requestId}>
      <div className="studio-campaign-output">
        <h3 role="status">{[formatStudioCopy(t.version, { n: selected.versionNo }), t[state.channel],
          state.latestEdit && t.savedEdit, selected.approval === "approved" && t.approved,
          limit && formatStudioCopy(t.characterBudget, { count: Array.from(selected.body).length, limit })].filter(Boolean).join(" · ")}</h3>
        <Wording version={selected} locale={locale} />
        {state.usagePending && checkButton && <div className="studio-campaign-buttons"><span role="status">{t.settling}</span>{checkButton}</div>}
        {newerWork && <p className="studio-campaign-note">{t.newer} <Link prefetch={false} href={withLocation(`${actions}/${state.actionId}`, locationSlug)}>{t.tasks}</Link></p>}
        {state.latestEdit && (
          <details>
            <summary>{formatStudioCopy(t.original, { n: state.version.versionNo })}</summary>
            <Wording version={state.version} locale={locale} />
            {reviewLink(state.version)}
          </details>
        )}
        {command && (
          <div className="studio-campaign-buttons">
            {reviewLink(selected)}
            {canRevise && reviewLink(selected, true)}
            {canRevise && onRefine && <Button size="sm" variant="outline" disabled={disabled} onClick={onRefine}>{t.refine}</Button>}
            {canRevise && editBrief}
            {!newerWork && newBrief}
          </div>
        )}
        {(showPosting || earlierReports.length > 0 || (command && manualPosting)) && (
          <div className="grid gap-2" data-testid="studio-campaign-posting">
            {showPosting && <PostingCheck key={`${posting.versionId}:${posting.status}:${posting.id}`}
              surface="studio" channel={state.channel} actionId={state.actionId} target={posting} locale={locale}
              writable={!!command} disabled={disabled} onRefresh={onRefresh} checkLabel={checkLabel} />}
            {earlierReports.map((report, index) => (
              <PostingCheck key={report.versionId} surface="studio" channel={state.channel} actionId={state.actionId}
                target={report} locale={locale} writable={!!command && posting?.status !== "posted" && index === 0}
                disabled={disabled} onRefresh={onRefresh} checkLabel={posting?.status === "pending" ? undefined : checkLabel} />
            ))}
            {command && manualPosting && <PostingCheck key={manualPosting.versionId}
              surface="studio" channel={state.channel} actionId={state.actionId} locale={locale}
              target={{ ...manualPosting, status: "manual" }} writable disabled={disabled} onRefresh={onRefresh}
              checkLabel={posting?.status === "posted" ? undefined : checkLabel} />}
          </div>
        )}
      </div>
    </CampaignReply>
  )
}
