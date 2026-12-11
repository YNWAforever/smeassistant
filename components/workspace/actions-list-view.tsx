import Link from "next/link"
import type { ReactNode } from "react"
import { Clock3, MapPin, ShieldCheck } from "lucide-react"

import { EmptyState } from "@/components/kinnso/states"
import { AskKinnsoLink } from "@/components/kinnso/ask-kinnso-link"
import { LinkPendingArrow } from "@/components/kinnso/link-pending"
import { FactType } from "@/components/product-ui"
import { ActionsQueueFrame, type QueueView } from "@/components/workspace/actions-queue-frame"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { LocationSelect } from "@/components/workspace/location-select"
import { ActionSearch } from "@/components/workspace/action-filters"
import { BulkActionSelection, type AssignmentMember } from "@/components/workspace/bulk-action-dialog"
import { BulkApprove } from "@/components/workspace/bulk-approve"
import { TemplateIcon } from "@/components/workspace/template-icon"
import type { BulkApproveItem } from "@/lib/workspace/bulk-approve"
import { copy, type PrototypeLocale } from "@/lib/copy"
import { resolveText } from "@/lib/domain"
import type { WorkspaceRole } from "@/lib/workspace/authorize-workspace"
import { effortLabel, formatDateTime, priorityClass, priorityLabel, withLocation } from "@/lib/workspace/format"
import type { ActionOverview } from "@/lib/workspace/overview"
import type { ActionFilters, ActionListResult } from "@/lib/workspace/queries-pages"
import { evidenceValueLabel, sourceLabel } from "@/lib/workspace/source-label"
import { fill } from "@/lib/copy-ui"

export interface ActionsListViewProps {
  locale: PrototypeLocale
  workspaceSlug: string
  workspaceId: string
  timezone: string
  role: WorkspaceRole
  locations: Array<{ slug: string; name: string }>
  /** Id of the scoped location; null for `all`. */
  locationId: string | null
  filters: ActionFilters
  result: ActionListResult
  bulkEnabled?: boolean
  members?: AssignmentMember[]
  /** The open action's detail (?open=id), shown beside the list on wide screens. */
  panel?: ReactNode
  /** Safe drafts on this page that can be approved together (lib/workspace/bulk-approve.ts). */
  bulkApprove?: BulkApproveItem[]
}

/** A queue tab's URL. Status tabs keep the list's filters; Due and Fix Pack keep only the location. */
export function tabHref(base: string, filters: ActionFilters, view: string): string {
  const query = new URLSearchParams()
  if (view === "due" || view === "fixpack") {
    if (filters.location) query.set("location", filters.location)
    query.set("view", view)
    return `${base}/actions?${query}`
  }
  if (filters.location) query.set("location", filters.location)
  if (filters.channel) query.set("channel", filters.channel)
  if (filters.status) query.set("status", filters.status)
  if (filters.pageSize) query.set("pageSize", String(filters.pageSize))
  if (filters.q) query.set("q", filters.q)
  if (filters.assignee) query.set("assignee", filters.assignee)
  if (filters.due) query.set("due", filters.due)
  if (view !== "all") query.set("view", view)
  const qs = query.toString()
  return qs ? `${base}/actions?${qs}` : `${base}/actions`
}

function ActionCard({ action, locale, base, timezone, location, previewHref, canAct = true }: { action: ActionOverview; locale: PrototypeLocale; base: string; timezone: string; location: string; previewHref?: string; canAct?: boolean }) {
  const pc = copy[locale].workspaceActions.actionsList
  const href = withLocation(action.templateKey === "google-reconnect" ? `${base}/business/integrations` : `${base}/actions/${action.id}`, location)
  const phase = action.displayPhaseKey
  // Same verbs as Today: say what happens next. A confirmed text waits to be copied.
  const focus = copy[locale].ownerFocus
  const closed = ["completed", "dismissed", "cancelled", "expired"].includes(action.actionState)
  const cta = closed ? focus.view : phase === "draft_ready" || phase === "changes_requested" ? focus.review : phase === "approved_export_ready" ? (canAct ? focus.export : focus.view) : phase === "requires_connection" ? pc.reviewDependency : action.missingInputs.length > 0 ? pc.reviewInputs : phase === "draft_failed" ? pc.tryAgain : phase === "answers_saved" ? pc.continueTask : pc.openAction
  const assigneeName = action.assignee?.name || (action.assignee ? pc.assignedMemberUnavailable : pc.unassigned)
  return (
    <article className="action-card">
      <div className="action-card-top">
        <span className="action-scope"><MapPin />{resolveText(action.location.name, locale)}</span>
      </div>
      <div className="action-card-content"><TemplateIcon templateKey={action.templateKey} /><div><h2>{resolveText(action.title, locale)}</h2><p>{resolveText(action.summary, locale)}</p></div></div>
      {/* What an owner scans the list for, without opening anything: how urgent, where it stands, how long it takes. */}
      <div className="action-card-badges"><Badge variant="outline" className={priorityClass(action.priority)}>{priorityLabel(action.priority, locale)}</Badge><Badge variant="outline">{resolveText(action.displayPhase, locale)}</Badge><span className="action-card-effort"><Clock3 aria-hidden="true" />{effortLabel(action.effortMinutes, locale)}</span></div>
      <details className="trust-disclosure action-card-evidence">
        <summary>{pc.seeEvidence}</summary>
        <div className="action-evidence"><p className="eyebrow">{sourceLabel(action.evidence.source, locale)}</p><FactType type={action.evidence.factType} />{action.evidence.value && <strong className="action-evidence-value">{evidenceValueLabel(action.evidence.value, locale)}</strong>}<p>{resolveText(action.evidence.detail, locale)}</p><small>{[resolveText(action.evidence.freshness, locale), formatDateTime(action.evidence.observedAt, locale, timezone)].filter(Boolean).join(" · ")}</small></div>
        <dl className="action-card-meta"><div><dt>{pc.assignee}</dt><dd className="break-all">{assigneeName}</dd></div><div><dt>{pc.due}</dt><dd>{action.dueAt ? formatDateTime(action.dueAt, locale, timezone) : "—"}</dd></div><div><dt>{pc.inputs}</dt><dd>{action.missingInputs.length ? (fill(pc.missing, { missingInputs: action.missingInputs.length })) : pc.ready}</dd></div></dl>
      </details>
      <div className="action-card-footer"><span>{pc.lastChanged}{formatDateTime(action.updatedAt, locale, timezone)}</span><span className="action-card-links">{previewHref && <Link className="action-preview-link" href={previewHref} scroll={false}>{copy[locale].shell.panel.preview}</Link>}<Button asChild><Link href={href}>{cta}<LinkPendingArrow locale={locale} /></Link></Button></span></div>
    </article>
  )
}

/**
 * The queue's empty state: with filters on it offers to clear them (an empty
 * filtered list says nothing about the evidence); with none it says there is
 * nothing to do and offers a new action to those who may start one.
 */
function QueueEmpty({ locale, filtered, clearHref, newHref }: { locale: PrototypeLocale; filtered: boolean; clearHref: string; newHref: string | null }) {
  const t = copy[locale].shell.empty
  const item = filtered ? t.filtered : t.actions
  const href = filtered ? clearHref : newHref
  return <EmptyState locale={locale} kind={filtered ? "noData" : "allDone"} title={item.title} body={item.body} action={href ? <Button asChild variant={filtered ? "outline" : "default"} className="min-h-11"><Link href={href}>{item.action}</Link></Button> : undefined} />
}

export function ActionsListView({ locale, workspaceSlug, workspaceId, timezone, role, locations, locationId, filters, result, bulkEnabled = false, members = [], panel, bulkApprove = [] }: ActionsListViewProps) {
  const pc = copy[locale].workspaceActions.actionsList
  const base = `/${locale}/owner/${workspaceSlug}`
  const view = filters.view ?? "all"
  const location = filters.location ?? "all"
  const narrowed = Boolean(filters.channel || filters.status || filters.assignee || filters.due || view !== "all")
  // Preview opens the side panel and keeps the list's filters and page; google-reconnect has no detail to preview.
  const previewHref = (action: ActionOverview) => {
    if (action.templateKey === "google-reconnect") return undefined
    const list = tabHref(base, filters, view)
    const extra = new URLSearchParams()
    if (filters.cursor) extra.set("cursor", filters.cursor)
    extra.set("open", action.id)
    return `${list}${list.includes("?") ? "&" : "?"}${extra}`
  }
  const card = (action: ActionOverview) => <ActionCard key={action.id} action={action} locale={locale} base={base} timezone={timezone} location={location} previewHref={previewHref(action)} canAct={role !== "viewer"} />
  return (
    <ActionsQueueFrame
      locale={locale}
      workspaceSlug={workspaceSlug}
      role={role}
      view={view}
      location={location}
      counts={result.counts as Partial<Record<QueueView, number>>}
      tabHref={(key) => tabHref(base, filters, key)}
      tools={<><AskKinnsoLink locale={locale} workspaceSlug={workspaceSlug} location={location} label={pc.comparePriorities} ask="compare_priorities" /><LocationSelect locale={locale} value={location} locations={locations} className="location-select" /></>}
    >
      <div className={panel ? "actions-split" : undefined}>
        <div className="actions-split-list">
          <section className="filter-bar" aria-label={pc.actionFilters}>
            <ActionSearch key={filters.q ?? ""} value={filters.q ?? ""} label={pc.searchTitleAndSummary} submitLabel={pc.search} />
          </section>
          {narrowed && result.actions.length > 0 && <Link className="queue-clear-filters" href={tabHref(base, { location: filters.location }, "all")}>{copy[locale].shell.empty.filtered.action}</Link>}
          {role !== "viewer" && <BulkApprove locale={locale} items={bulkApprove} />}
          <div className="queue-summary"><span><strong>{result.actions.length}</strong> {result.actions.length === 1 ? pc.actionOnThisPage : pc.actionsOnThisPage}</span><span>{pc.sortedByPriorityUpdate}</span></div>
          {result.actions.length === 0 ? <QueueEmpty locale={locale} filtered={Boolean(filters.q || filters.channel || filters.status || filters.assignee || filters.due || view !== "all")} clearHref={tabHref(base, { location: filters.location }, "all")} newHref={role === "viewer" ? null : withLocation(`${base}/actions/new`, location)} /> : bulkEnabled && role !== "viewer" ? <BulkActionSelection key={JSON.stringify([workspaceId,role,locationId,filters.q,filters.assignee,filters.due,filters.channel,filters.status,view])} locale={locale} workspaceId={workspaceId} timezone={timezone} members={members} items={result.actions.map(action => ({ actionId: action.id, expectedUpdatedAt: action.updatedAt, title: resolveText(action.title,locale), closed: ["completed","dismissed","cancelled","expired"].includes(action.actionState) }))} cards={result.actions.map(card)} /> : <div className="action-list">{result.actions.map(card)}</div>}
          <nav className="queue-pages" aria-label={pc.listPages}>
            {filters.cursor && <Link href={tabHref(base, filters, view)}>{pc.refreshFirstPage}</Link>}
            {result.nextCursor && <Link href={`${tabHref(base, filters, view)}${tabHref(base, filters, view).includes("?") ? "&" : "?"}cursor=${encodeURIComponent(result.nextCursor)}`}>{pc.nextPage}</Link>}
          </nav>
        </div>
        {panel}
      </div>
      <details className="trust-disclosure"><summary>{copy[locale].home.trust}</summary><div className="queue-footnote"><ShieldCheck /><p><strong>{pc.separateLifecycleStates}</strong>{pc.actionAgentRunApproval}</p></div></details>
    </ActionsQueueFrame>
  )
}
