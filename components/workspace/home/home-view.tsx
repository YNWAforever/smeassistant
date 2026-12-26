import Link from "next/link"
import { ArrowRight, Clock3, FileClock, Sparkles } from "lucide-react"
import type { ReactNode } from "react"

import { PageHeader } from "@/components/kinnso/page-header"
import { FactType } from "@/components/product-ui"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { LocationSelect } from "@/components/workspace/location-select"
import { TemplateIcon } from "@/components/workspace/template-icon"
import type { PrototypeLocale } from "@/lib/copy"
import { homeCopyV2 } from "@/lib/copy-home-v2"
import { studioCampaignCopy } from "@/lib/copy-studio-campaign"
import { LinkPendingArrow } from "@/components/kinnso/link-pending"
import { fill } from "@/lib/copy-ui"
import { resultsNextCopy } from "@/lib/copy-results-next"
import { scanAgeLabel } from "@/components/workspace/results-next-step"
import { STALE_SCAN_DAYS, scanAgeDays } from "@/lib/workspace/results-next-step"
import { resolveText } from "@/lib/domain"
import type { ActionOverview } from "@/lib/workspace/overview"
import { effortLabel, formatDateTime, formatDay, priorityClass, priorityLabel, withLocation } from "@/lib/workspace/format"
import type { HomeBrief } from "@/lib/workspace/queries-pages"
import type { WorkspaceRole } from "@/lib/workspace/authorize-workspace"

/**
 * Owner Home v2: one next step, the drafts waiting for confirmation, one Kinnso
 * entry and an effort-only month strip. Performance, proof and evidence live in
 * Results; integration health and photos live in Business. Nothing here invents
 * a score or combines locations.
 */
export function HomeView({
  locale,
  workspaceSlug,
  timezone,
  locations,
  brief,
  role,
  studioEnabled = false,
  campaignEnabled = false,
  problems,
  followUps,
  gettingStarted,
  now = new Date(),
}: {
  locale: PrototypeLocale
  workspaceSlug: string
  timezone: string
  locations: Array<{ slug: string; name: string }>
  brief: HomeBrief
  role: WorkspaceRole
  studioEnabled?: boolean
  campaignEnabled?: boolean
  problems?: ReactNode
  followUps?: ReactNode
  gettingStarted?: ReactNode
  /** Injected by tests; the page renders on the server, so "now" never differs between server and client. */
  now?: Date
}) {
  const copy = homeCopyV2[locale]
  // QA F-07: say when the next step rests on an old scan, and where to look.
  const scanAge = brief.snapshot ? scanAgeDays(brief.snapshot.observedAt, now) : null
  const staleScan = brief.snapshot && scanAge !== null && scanAge > STALE_SCAN_DAYS ? brief.snapshot : null
  const base = `/${locale}/owner/${workspaceSlug}`
  const location = brief.locationSlug
  const priority = brief.priority
  const openTotal = brief.openActionCount ?? brief.openActions.length
  const awaitingApproval = (phase: ActionOverview["displayPhaseKey"]) => phase === "draft_ready" || phase === "changes_requested"
  const waiting = brief.openActions
    .filter((action) => awaitingApproval(action.displayPhaseKey) && action.id !== priority?.id)
    .slice(0, 3)
  const unscanned = priority === null && (locations.length === 0 || (location !== "all" && brief.snapshot === null))
  const allLocations = location === "all" && priority === null && !unscanned

  const hrefFor = (action: ActionOverview, versionId?: string) =>
    action.templateKey === "google-reconnect"
      ? withLocation(`${base}/business/integrations`, location)
      : withLocation(`${base}/actions/${encodeURIComponent(action.id)}${versionId ? `?version=${encodeURIComponent(versionId)}` : ""}`, location)
  const primaryHref = priority?.latestVersion ? hrefFor(priority, priority.latestVersion.id) : priority ? hrefFor(priority) : null
  const exportedPromotion = priority?.displayPhaseKey === "exported" &&
    (priority.templateKey === "offer-instagram-post" || priority.templateKey === "offer-google-post")
  const primaryLabel = role === "viewer"
    ? copy.view
    : priority?.latestVersion?.approvalState === "draft"
      ? copy.review
      // QA F-05: say where the task stands, not "start" after the owner began.
      : priority?.displayPhaseKey === "draft_failed"
        ? copy.tryAgain
        : priority?.displayPhaseKey === "answers_saved"
          ? copy.continueTask
          : exportedPromotion ? copy.viewCopy : copy.open
  const askHref = (ask: "promote_offer" | "write_ig" | "reply_reviews" | "plan_week") =>
    withLocation(`${base}/conversation?new=1&ask=${ask}`, location)
  const allTasks = <Link href={withLocation(`${base}/actions`, location)}>{copy.seeAllTasks}<ArrowRight aria-hidden="true" /></Link>

  return (
    <div className="home-v2">
      <PageHeader
        title={copy.title}
        description={studioEnabled ? copy.lead : undefined}
        actions={<LocationSelect locale={locale} value={location} locations={locations} className="location-select" ariaLabel={copy.chooseLocation} />}
      />
      {role === "viewer" && <p className="home-v2-viewer-note">{copy.viewerNote}</p>}
      {problems}

      {priority && (
        <section className="home-v2-next" aria-labelledby="home-v2-next-title">
          <p className="home-v2-eyebrow">{copy.nextStep}</p>
          <div className="home-v2-next-head">
            <TemplateIcon templateKey={priority.templateKey} size="lg" />
            <h2 id="home-v2-next-title">{resolveText(priority.title, locale)}</h2>
          </div>
          <p className="home-v2-next-body">{resolveText(priority.summary, locale)}</p>
          {brief.priorityPreview && <blockquote className="home-v2-preview">{brief.priorityPreview}</blockquote>}
          <div className="home-v2-next-meta">
            <Badge className={priorityClass(priority.priority)}>{priorityLabel(priority.priority, locale)}</Badge>
            <span><Clock3 aria-hidden="true" /> {effortLabel(priority.effortMinutes, locale)}</span>
            <span><FileClock aria-hidden="true" /> {resolveText(priority.displayPhase, locale)}</span>
          </div>
          {staleScan && scanAge !== null && (
            <p className="home-v2-scan-age">
              {fill(resultsNextCopy[locale].todayNote, { date: formatDay(staleScan.observedAt, locale, timezone), age: scanAgeLabel(scanAge, locale) })}{" "}
              <Link href={withLocation(`${base}/insights`, location)}>{resultsNextCopy[locale].todayLink}</Link>
            </p>
          )}
          <div className="home-v2-next-actions">
            {primaryHref && <Button asChild size="lg"><Link href={primaryHref}>{primaryLabel}<LinkPendingArrow locale={locale} /></Link></Button>}
            <details className="home-v2-why">
              <summary>{copy.whyThis}</summary>
              <div>
                <p>{copy.whyThisBody}</p>
                <p><FactType type={priority.evidence.factType} /> {priority.evidence.factType === "Observed" ? copy.observed : ""}{priority.evidence.source ? ` ${priority.evidence.source}` : ""} · {formatDateTime(priority.evidence.observedAt, locale, timezone)}</p>
                {resolveText(priority.evidence.detail, locale) && <p>{resolveText(priority.evidence.detail, locale)}</p>}
                <p><FactType type="Unknown" /> {copy.evidenceLimit}</p>
              </div>
            </details>
          </div>
        </section>
      )}

      {!priority && (
        <section className="home-v2-next home-v2-next--empty" aria-labelledby="home-v2-empty-title">
          <p className="home-v2-eyebrow">{copy.nextStep}</p>
          <h2 id="home-v2-empty-title">{unscanned ? copy.noScanTitle : allLocations ? copy.allLocationsTitle : copy.quietTitle}</h2>
          {(unscanned || allLocations || studioEnabled) && (
            <p className="home-v2-next-body">{unscanned ? copy.noScanBody : allLocations ? copy.allLocationsBody : copy.quietBody}</p>
          )}
          <div className="home-v2-next-actions">
            {unscanned && !allLocations
              ? <Button asChild size="lg"><Link href={`/${locale}/scan`}>{copy.noScanCta}<ArrowRight aria-hidden="true" /></Link></Button>
              : <Button asChild size="lg"><Link href={withLocation(`${base}/actions/new`, location)}>{copy.quietCta}<ArrowRight aria-hidden="true" /></Link></Button>}
          </div>
        </section>
      )}

      {waiting.length > 0 && (
        <section className="home-v2-waiting" aria-labelledby="home-v2-waiting-title">
          <div className="home-v2-section-head">
            <div>
              <h2 id="home-v2-waiting-title">{copy.waiting}</h2>
              <p>{copy.waitingLead}</p>
            </div>
            {allTasks}
          </div>
          <ul>
            {waiting.map((action) => (
              <li key={action.id}>
                <div>
                  <strong>{resolveText(action.title, locale)}</strong>
                  {action.latestVersion && <small>{`v${action.latestVersion.versionNo}`}</small>}
                </div>
                <Link href={hrefFor(action, action.latestVersion?.id)}>{copy.review}<LinkPendingArrow locale={locale} /></Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {studioEnabled && (
        <section className="home-v2-ask" aria-labelledby="home-v2-ask-title">
          <Sparkles aria-hidden="true" />
          <div>
            <h2 id="home-v2-ask-title">{copy.askTitle}</h2>
            <p>{copy.askBody}</p>
          </div>
          <Link className="home-v2-ask-input" href={withLocation(`${base}/conversation`, location)}>
            <span>{copy.askPlaceholder}</span>
            <strong>{copy.askCta}<ArrowRight aria-hidden="true" /></strong>
          </Link>
          <div className="home-v2-ask-suggestions">
            {campaignEnabled && role !== "viewer"
              ? <Link prefetch={false} href={askHref("promote_offer")}>{studioCampaignCopy[locale].starter}</Link>
              : <Link href={askHref("write_ig")}>{copy.askIg}</Link>}
            <Link href={askHref("reply_reviews")}>{copy.askReply}</Link>
            <Link href={askHref("plan_week")}>{copy.askPlan}</Link>
          </div>
        </section>
      )}

      <section className="home-v2-month" aria-labelledby="home-v2-month-title">
        <h2 id="home-v2-month-title">{copy.month}</h2>
        <dl>
          <div><dt>{copy.completed}</dt><dd>{brief.month.completed}</dd></div>
          <div><dt>{copy.waitingCount}</dt><dd>{brief.month.awaitingApproval}</dd></div>
          <div><dt>{copy.openCount}</dt><dd>{openTotal}</dd></div>
        </dl>
        {!studioEnabled && waiting.length === 0 && allTasks}
        <Link href={withLocation(`${base}/insights`, location)}>{copy.results}<ArrowRight aria-hidden="true" /></Link>
      </section>

      {followUps}

      {gettingStarted}
    </div>
  )
}
