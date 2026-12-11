"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import {
  ArrowRight, CheckCircle2, ChevronRight, Circle, FileImage, Globe, Image as ImageIcon, Languages, LoaderCircle, MapPinned, MessageSquareText,
  Newspaper, Search, Sparkles, Star, UserRoundPen, WandSparkles, XCircle,
} from "lucide-react"
import { toast } from "sonner"

import { RoleNotice } from "@/components/states/role-notice"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { AskKinnsoLink } from "@/components/kinnso/ask-kinnso-link"
import { CapabilityBadge, FactType, PageIntro, SectionCard } from "@/components/product-ui"
import { LocationSelect } from "@/components/workspace/location-select"
import { copy, type PrototypeLocale } from "@/lib/copy"
import { type FactType as EvidenceFactType } from "@/lib/domain"
import type { WorkspaceRole } from "@/lib/workspace/authorize-workspace"
import { createObjectiveAction } from "@/lib/workspace/client"
import { effortLabel, withLocation } from "@/lib/workspace/format"
import { isOfferTemplate, TEMPLATES, type OfferTemplateKey, type TemplateKey } from "@/lib/workspace/templates"
import { clearNewTaskGoal, peekNewTaskGoal, subscribeNewTaskGoal } from "@/lib/workspace/new-task-handoff"
import { t } from "@/lib/i18n"
import { fill } from "@/lib/copy-ui"

export interface CreateViewProps {
  locale: PrototypeLocale
  workspaceSlug: string
  workspaceId: string
  role: WorkspaceRole
  inScope: boolean
  location: string
  locationId: string | null
  locations: Array<{ slug: string; name: string }>
  /** Open actions in the scoped location: template → { id, evidence detail }. Marks a goal "evidence-led". */
  openActions: Array<{ id: string; templateKey: TemplateKey; evidence: string; freshness: string; factType?:EvidenceFactType; source?:string }>
  /** `?template=` from Ask Kinnso's "Make this a task": preselects that goal and takes the owner's stashed words. */
  initialTemplate?: string
}

const ICONS: Record<Exclude<TemplateKey, OfferTemplateKey>, typeof MessageSquareText> = {
  "review-response": MessageSquareText,
  "review-request": Star,
  "gbp-profile-fix": MapPinned,
  "gbp-photo-pack": ImageIcon,
  "gbp-post": Newspaper,
  "social-post": FileImage,
  "ig-bio": UserRoundPen,
  "ig-highlights": Sparkles,
  "visibility-content": Search,
  "website-basics": Globe,
  "local-seo-brief": Search,
  "menu-translation": Languages,
  "google-reconnect": Globe,
}

/**
 * Goals the owner can start from an objective: every template with an agent
 * (system/checklist templates come from evidence only). Offer-backed templates
 * are excluded: they need a confirmed offer and are created from Offers.
 */
const GOALS = TEMPLATES.filter(
  (template): template is typeof template & { key: Exclude<TemplateKey, OfferTemplateKey> } =>
    template.agentKey !== null && !isOfferTemplate(template),
)

/**
 * P2.1 item 1: Create leads with the three workflows Phase 2 completes end to
 * end — review reply, FAQ + JSON-LD and website basics. Everything else stays
 * reachable in the same tab, below them, rather than competing for the same
 * attention in one flat grid.
 */
const LEAD_KEYS: readonly TemplateKey[] = ["review-response", "visibility-content", "website-basics"]
const LEAD_GOALS = GOALS.filter((goal) => LEAD_KEYS.includes(goal.key))
const SECONDARY_GOALS = GOALS.filter((goal) => !LEAD_KEYS.includes(goal.key))
/** Lead-first everywhere, so the recommended tab and the full list agree on order. */
const ORDERED_GOALS = [...LEAD_GOALS, ...SECONDARY_GOALS]

export function CreateView({ locale, workspaceSlug, workspaceId, role, inScope, location, locationId, locations, openActions, initialTemplate }: CreateViewProps) {
  const pc = copy[locale].workspaceActions.create
  const router = useRouter()
  const base = `/${locale}/owner/${workspaceSlug}`
  const labels = copy[locale].workspace.templates
  const inputs = copy[locale].workspace.inputs
  const openByTemplate = new Map(openActions.map((a) => [a.templateKey, a]))
  const initialGoal = ORDERED_GOALS.find((goal) => goal.key === initialTemplate) ?? null
  const [selectedKey, setSelectedKey] = useState<TemplateKey>(initialGoal?.key ?? LEAD_GOALS[0].key)
  const initialKey = initialGoal?.key ?? null
  // The owner's words from Ask Kinnso, read from this tab's sessionStorage
  // (null while server rendering). What the owner types replaces them.
  const stashedGoal = useSyncExternalStore(
    subscribeNewTaskGoal,
    () => (initialKey ? peekNewTaskGoal(initialKey) : null),
    () => null,
  )
  const [typedObjective, setTypedObjective] = useState<string | null>(null)
  const objective = typedObjective ?? stashedGoal ?? ""
  const objectiveField = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (stashedGoal) objectiveField.current?.focus()
  }, [stashedGoal])
  function setObjective(value: string) {
    // The stash prefills one form only: once the owner edits, it is spent.
    clearNewTaskGoal()
    setTypedObjective(value)
  }
  const [stage, setStage] = useState<"idle" | "queued" | "failed">("idle")
  const [failure, setFailure] = useState<string | null>(null)
  const selected = ORDERED_GOALS.find((goal) => goal.key === selectedKey) ?? ORDERED_GOALS[0]
  const existing = openByTemplate.get(selected.key) ?? null
  const canCreate = role !== "viewer" && inScope
  /** Inputs the scan already holds for a scan-backed task (the sampled reviews behind a review reply). */
  const scanSupplies = (key: string) => key === "reviews_without_response" && existing?.factType === "Observed"
  // QA F-10: the field is labelled optional, so it is. A blank one records
  // the chosen task itself as the objective (the route needs a non-empty one).
  const objectiveToSend = (objective.trim() || labels[selected.key].title).slice(0, 500)
  const reviewPanel = useRef<HTMLDivElement>(null)
  function choose(key: TemplateKey) {
    setSelectedKey(key)
    setStage("idle")
    // On a phone the choice and its Start button sit below every card; bring them into view.
    const panel = reviewPanel.current
    if (panel && typeof window !== "undefined" && window.matchMedia?.("(max-width: 767px)").matches) {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      panel.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" })
    }
  }

  async function startDraft() {
    if (!canCreate) return
    setStage("queued")
    setFailure(null)
    const result = await createObjectiveAction({ workspace_id: workspaceId, template_key: selected.key, location_id: locationId, objective: objectiveToSend, run: true })
    if (!result.ok) {
      setStage("failed")
      setFailure(result.error)
      if (result.status === 403) toast.error(pc.yourRoleOrLocation)
      else if (result.status === 429) toast.error(copy[locale].workspace.offers.errors.rate)
      return
    }
    clearNewTaskGoal()
    // A 201 only means the action row exists. The run's own outcome comes back
    // in the same response, so report what actually happened rather than
    // promising a draft that may already have failed or be waiting on input.
    const { actionId, versionId, state, factsNeeded, runError } = result.data
    if (runError === "ai_budget_reached") {
      // P3.5a: the action exists; only the draft was refused, before any model call.
      toast.error(t(locale, "budget.aiLimit"))
    } else if (runError === "ai_paused") {
      // P3.5d: the action exists; AI drafting is paused for maintenance.
      toast.error(t(locale, "pause.ai"))
    } else if (runError === "run_in_progress") {
      // F-14: the same objective was submitted twice; the first draft is still being written.
      toast.message(pc.actionCreatedRunInProgress)
    } else if (runError) {
      toast.error(pc.actionCreatedButThe)
    } else if (factsNeeded?.length) {
      toast.message(pc.actionCreatedAFew)
    } else if (state === "failed") {
      toast.error(pc.draftFailedRetry)
    } else if (versionId) {
      toast.success(pc.actionCreatedAndThe)
    } else {
      toast.success(pc.actionCreated)
    }
    router.push(withLocation(`${base}/actions/${actionId}`, location))
  }

  /**
   * One card renderer for every group, so the lead group and the rest can never
   * drift into showing different facts about the same template. The capability
   * badge comes from the template registry, which is the same source
   * lib/capabilities.ts is tested against — four of these are Beta.
   */
  function goalCard(goal: (typeof GOALS)[number]) {
    const Icon = ICONS[goal.key]
    const open = openByTemplate.get(goal.key)
    return (
      <button key={goal.key} type="button" className={selectedKey === goal.key ? "goal-card is-selected" : "goal-card"} aria-pressed={selectedKey === goal.key} onClick={() => choose(goal.key)}>
        <span><Icon /></span>
        <div>
          {/* QA F-10: only a scan-backed card carries a source badge; "Your idea" labelled ideas the owner never had. */}
          {open && open.factType !== "Recommended" && <Badge variant="outline">{open.factType === "Observed" ? pc.evidenceLed : pc.sourceUnconfirmed}</Badge>}
          {/* "Live" is the normal case; only a Beta or connection-gated writer needs a label. */}
          {goal.capability !== "Live" && <CapabilityBadge value={goal.capability} />}
          <h2>{labels[goal.key].title}</h2>
          <p>{open ? open.evidence : labels[goal.key].summary}</p>
          <small>{fill(pc.toReview, { effortMinutes: effortLabel(goal.effortMinutes, locale) })}</small>
        </div>
        <ChevronRight />
      </button>
    )
  }

  return (
    <div className="create-page">
      <PageIntro
        eyebrow={pc.outcomeLedCreationCentre}
        title={pc.whatDoYouWant}
        description={pc.chooseABusinessOutcome}
        actions={<><AskKinnsoLink locale={locale} workspaceSlug={workspaceSlug} location={location} label={copy[locale].shell.assistant.name} /><LocationSelect locale={locale} value={location} locations={locations} className="location-select" /><Button asChild variant="outline"><Link href={withLocation(`${base}/actions`, location)}>{pc.openActionQueue}<ArrowRight /></Link></Button></>}
      />
      {!canCreate && <RoleNotice kind="createReadOnly" locale={locale} />}
      <div className="create-tabs">
        <div className="goal-card-grid">{LEAD_GOALS.map(goalCard)}</div>
        <details className="other-goals owner-disclosure" open={initialGoal !== null && !LEAD_KEYS.includes(initialGoal.key) ? true : undefined}>
          <summary>{pc.otherCapabilities}</summary>
          <div className="goal-card-grid">{SECONDARY_GOALS.map(goalCard)}</div>
        </details>
      </div>
      <div className="create-review-layout" ref={reviewPanel}>
        <SectionCard className="create-choice">
          {existing && <p className="eyebrow">{pc.whyThisIsSuggested}</p>}<h2>{labels[selected.key].title}</h2>
          <details className="owner-disclosure"><summary>{copy[locale].home.trust}</summary><div className="fact-stack">{existing ? <div><FactType type={existing.factType ?? "Unknown"} /><p>{existing.source ? `${existing.source} · ` : ""}{existing.evidence}{existing.freshness ? ` · ${existing.freshness}` : ""}</p></div> : <div><FactType type="Unknown" /><p>{pc.noMeasuredEvidenceBacks}</p></div>}<div><FactType type="Recommended" /><p>{labels[selected.key].summary}</p></div></div></details>
          <div className="field-stack"><Label htmlFor="objective">{pc.objectiveLabel}</Label><Textarea ref={objectiveField} id="objective" rows={4} value={objective} onChange={(event) => setObjective(event.target.value)} placeholder={pc.forExamplePromoteThis} disabled={!canCreate || stage === "queued"} /><small>{pc.theObjectiveIsRecorded}</small></div>
          {existing && <p className="limitation-note"><Sparkles /> {pc.anOpenActionOf} <Link href={withLocation(`${base}/actions/${existing.id}`, location)}>{pc.openTheExistingAction}</Link></p>}
          {/* QA F-10: Start sits right under the choice, above the details, instead of below a second card. */}
          {stage === "idle" && <Button className="w-full min-h-11" onClick={() => void startDraft()} disabled={!canCreate}><WandSparkles /> {role === "viewer" ? copy[locale].shell.access.askOwnerAction : pc.createTheActionAnd}</Button>}
          {stage === "queued" && <div className="run-state-box run-running" role="status"><LoaderCircle className="animate-spin" /><div><strong>{pc.creatingTheActionAnd}</strong><span>{pc.validatingSourceEvidenceGuardrails}</span></div></div>}
          {stage === "failed" && <div className="run-state-box run-failed" role="alert"><XCircle /><div><strong>{pc.theActionCouldNot}</strong><span>{pc.existingWorkIsPreserved}{failure ? ` · ${failure}` : ""}</span></div><Button variant="outline" onClick={() => void startDraft()}>{copy[locale].workspace.packs.retry}</Button></div>}
          {/* What the draft may still need: things Kinnso asks for on the task page, not warnings. */}
          <div className="required-inputs"><strong>{pc.requiredBeforeStarting}</strong>{selected.requiredInputs.length === 0 ? <span><CheckCircle2 /> {pc.noExtraInputsNeeded}</span> : selected.requiredInputs.map((key) => scanSupplies(key) ? <span key={key}><CheckCircle2 /> {inputs[key] ?? key} · {pc.scanHasIt}</span> : <span key={key}><Circle /> {inputs[key] ?? key}</span>)}<span><CheckCircle2 /> {pc.ownerStillConfirmsFactual}</span></div>
        </SectionCard>
        <SectionCard className="usage-before-generation">
          <p className="eyebrow">{pc.usageAndDelivery}</p><h2>{pc.generationAndRevisionUse}</h2>
          <p>{pc.oneApprovedDeliveryIs}</p>
          <small>{fill(pc.scope, { scope: location === "all" ? pc.scopeAll : locations.find((l) => l.slug === location)?.name ?? location })}</small>
        </SectionCard>
      </div>
    </div>
  )
}
