"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import {
  AlertTriangle, ArrowRight, CheckCircle2, ChevronRight, ExternalLink, FileImage, Globe, Image as ImageIcon, Languages, LoaderCircle, MapPinned, MessageSquareText,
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
import { t } from "@/lib/i18n"
import { fill } from "@/lib/copy-ui"

export interface CreateViewProps {
  locale: PrototypeLocale
  workspaceSlug: string
  workspaceId: string
  role: WorkspaceRole
  inScope: boolean
  foodBusiness?: boolean
  location: string
  locationId: string | null
  locations: Array<{ slug: string; name: string }>
  captionPhotoId?: string
  /** Open actions in the scoped location: template → { id, evidence detail }. Marks a goal "evidence-led". */
  openActions: Array<{ id: string; templateKey: TemplateKey; evidence: string; freshness: string; factType?:EvidenceFactType; source?:string }>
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
 * Only tools whose form was reached and read on the pilot account are offered.
 * The poster designer's page responds but its generate form never rendered, so
 * it stays out of the owner screen until that is verified.
 */
const FIMMICK_TOOLS = [
  { path: "/agents/ai-image-editor-PRO-multi-photo", title: "editPhoto", hint: "editPhotoHint", icon: ImageIcon },
] as const

/**
 * The portal localises Tool pages by path: /en/ and /zh-HK/ resolve, /zh-TW/ is
 * a 404. Taiwan owners get the Traditional Chinese portal rather than English.
 */
export function fimmickPortalHref(locale: PrototypeLocale, path: string) {
  return `https://aip.fimmick.com/${locale === "en" ? "en" : "zh-HK"}${path}`
}

export function CreateView({ locale, workspaceSlug, workspaceId, role, inScope, foodBusiness = false, location, locationId, locations, openActions, captionPhotoId }: CreateViewProps) {
  const pc = copy[locale].workspaceActions.create
  const router = useRouter()
  const base = `/${locale}/owner/${workspaceSlug}`
  const labels = copy[locale].workspace.templates
  const inputs = copy[locale].workspace.inputs
  const openByTemplate = new Map(openActions.map((a) => [a.templateKey, a]))
  const leadKeys: readonly TemplateKey[] = ["social-post", "review-response", foodBusiness ? "menu-translation" : "visibility-content"]
  const leadGoals = GOALS.filter(goal => leadKeys.includes(goal.key)).sort((left, right) => leadKeys.indexOf(left.key) - leadKeys.indexOf(right.key))
  const secondaryGoals = GOALS.filter(goal => !leadKeys.includes(goal.key))
  const [selectedKey, setSelectedKey] = useState<TemplateKey>("social-post")
  const [objective, setObjective] = useState("")
  const [stage, setStage] = useState<"idle" | "queued" | "failed">("idle")
  const [draftMode, setDraftMode] = useState<"assisted" | "manual">("assisted")
  const [failure, setFailure] = useState<string | null>(null)
  const startPending = useRef(false)
  const assetsLinkRef = useRef<HTMLAnchorElement>(null)
  const focusAssetsAfterFailure = useRef(false)
  const photoUnavailable = stage === "failed" && failure === "caption_photo_unavailable"
  const connectionFailed = failure === "network" || failure === "offline"
  const selected = GOALS.find((goal) => goal.key === selectedKey) ?? leadGoals[0]
  const photoId = selected.key === "social-post" ? captionPhotoId : undefined
  const existing = photoId ? null : openByTemplate.get(selected.key) ?? null
  const canCreate = role !== "viewer" && inScope

  useEffect(() => {
    if (!photoUnavailable || !focusAssetsAfterFailure.current) return
    focusAssetsAfterFailure.current = false
    const link = assetsLinkRef.current
    if (link && link.ownerDocument.activeElement === link.ownerDocument.body) link.focus()
  }, [photoUnavailable])

  async function startDraft(trigger: HTMLButtonElement, mode: "assisted" | "manual") {
    if (!canCreate || startPending.current) return
    startPending.current = true
    setDraftMode(mode)
    setStage("queued")
    setFailure(null)
    const result = await createObjectiveAction({
      workspace_id: workspaceId,
      template_key: selected.key,
      location_id: locationId,
      objective: objective.trim() || labels[selected.key].title,
      run: mode === "assisted" && !photoId,
      ...(photoId ? { caption_photo_id: photoId } : {}),
    })
    if (!result.ok) {
      startPending.current = false
      focusAssetsAfterFailure.current = result.error === "caption_photo_unavailable" && trigger.ownerDocument.activeElement === trigger
      setStage("failed")
      setFailure(result.error)
      if (result.status === 403) toast.error(pc.yourRoleOrLocation)
      else if (result.status === 429) toast.error(copy[locale].workspace.offers.errors.rate)
      return
    }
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
    const detailPath = `${base}/actions/${actionId}`
    const photoPath = photoId ? `${detailPath}?photo=${encodeURIComponent(photoId.toLowerCase())}` : detailPath
    const section = mode === "manual" ? "#draft-content" : photoId ? "#inputs" : ""
    router.push(`${withLocation(photoPath, location)}${section}`)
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
      <button key={goal.key} type="button" className={selectedKey === goal.key ? "goal-card is-selected" : "goal-card"} aria-pressed={selectedKey === goal.key} disabled={stage === "queued"} onClick={() => { setSelectedKey(goal.key); setStage("idle") }}>
        <span><Icon /></span>
        <div>
          <Badge variant="outline">{open?.factType==='Observed' ? pc.evidenceLed : open?.factType==='Recommended' || !open ? pc.ownerObjective : pc.sourceUnconfirmed}</Badge>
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
      {canCreate && <section className="create-visual-tools" aria-labelledby="visual-tools-title">
        <h2 id="visual-tools-title">{pc.visualTools}</h2>
        <p>{pc.portalAccess}</p>
        <ul className="destination-list">
          {FIMMICK_TOOLS.map(({ path, title, hint, icon: Icon }) => (
            <li key={path}><a className="destination-row" href={fimmickPortalHref(locale, path)} target="_blank" rel="noopener noreferrer">
              <span className="destination-icon"><Icon aria-hidden="true" /></span>
              <span className="destination-text"><strong>{pc[title]}</strong><small>{pc[hint]}</small><span className="sr-only"> {pc.opensInNewTab}</span></span>
              <ExternalLink className="destination-chevron" aria-hidden="true" />
            </a></li>
          ))}
        </ul>
        <Link className="text-link" href={withLocation(`${base}/business/assets?upload=photo`, location)}>{pc.uploadResult}<ArrowRight aria-hidden="true" /></Link>
      </section>}
      <div className="create-tabs">
        <div className="goal-card-grid">{leadGoals.map(goalCard)}</div>
        <details className="other-goals owner-disclosure">
          <summary>{pc.otherCapabilities}</summary>
          <div className="goal-card-grid">{secondaryGoals.map(goalCard)}</div>
        </details>
      </div>
      <section className="create-review-layout scroll-mt-20" id="caption-draft" aria-labelledby="goal-review-title" tabIndex={-1}>
        <SectionCard>
          <p className="eyebrow">{existing ? pc.whyThisIsSuggested : pc.ownerObjective}</p><h2 id="goal-review-title">{labels[selected.key].title}</h2>
          <details className="owner-disclosure"><summary>{copy[locale].home.trust}</summary><div className="fact-stack">{existing ? <div><FactType type={existing.factType ?? "Unknown"} /><p>{existing.source ? `${existing.source} · ` : ""}{existing.evidence}{existing.freshness ? ` · ${existing.freshness}` : ""}</p></div> : <div><FactType type="Unknown" /><p>{pc.noMeasuredEvidenceBacks}</p></div>}<div><FactType type="Recommended" /><p>{labels[selected.key].summary}</p></div></div></details>
          <div className="field-stack"><Label htmlFor="objective">{pc.objectiveLabel}</Label><Textarea id="objective" maxLength={500} rows={4} value={objective} onChange={(event) => setObjective(event.target.value)} placeholder={pc.forExamplePromoteThis} disabled={!canCreate || stage === "queued"} /><small>{pc.theObjectiveIsRecorded}</small></div>
          <div className="required-inputs"><strong>{pc.requiredBeforeStarting}</strong>{selected.requiredInputs.length === 0 ? <span><CheckCircle2 /> {pc.noExtraInputsNeeded}</span> : selected.requiredInputs.map((key) => <span key={key}><AlertTriangle /> {inputs[key] ?? key}</span>)}<span><CheckCircle2 /> {pc.ownerStillConfirmsFactual}</span></div>
          {existing && <p className="limitation-note"><Sparkles /> {pc.anOpenActionOf} <Link href={withLocation(`${base}/actions/${existing.id}`, location)}>{pc.openTheExistingAction}</Link></p>}
        </SectionCard>
        <SectionCard className="usage-before-generation">
          <p className="eyebrow">{pc.usageAndDelivery}</p><h2>{pc.generationAndRevisionUse}</h2>
          <p>{pc.oneApprovedDeliveryIs}</p>
          {!photoUnavailable && <Button className="w-full aria-disabled:pointer-events-none aria-disabled:opacity-50"
            onClick={(event) => void startDraft(event.currentTarget, "assisted")} disabled={!canCreate}
            aria-disabled={stage === "queued" || undefined} aria-describedby={stage === "failed" && draftMode === "assisted" ? "create-task-error" : undefined}>
            <WandSparkles /> {role === "viewer" ? copy[locale].shell.access.askOwnerAction : stage === "failed" && draftMode === "assisted" ? copy[locale].workspace.packs.retry : pc.createTheActionAnd}
          </Button>}
          {canCreate && !photoId && <Button variant="outline" className="w-full aria-disabled:pointer-events-none aria-disabled:opacity-50"
            onClick={event => void startDraft(event.currentTarget, "manual")} aria-disabled={stage === "queued" || undefined}
            aria-describedby={stage === "failed" && draftMode === "manual" ? "create-task-error" : undefined}>
            {pc.writeMyOwnDraft}
          </Button>}
          {stage === "queued" && <div className="run-state-box run-running" role="status"><LoaderCircle className="animate-spin" /><div><strong>{photoId ? pc.openingCaptionTask : draftMode === "manual" ? pc.openingTask : pc.creatingTheActionAnd}</strong>{!photoId && draftMode === "assisted" && <span>{pc.validatingSourceEvidenceGuardrails}</span>}</div></div>}
          {stage === "failed" && <div className="run-state-box run-failed" role="alert">
            <XCircle /><div id="create-task-error"><strong>{pc.theActionCouldNot}</strong>
              <span>{photoUnavailable ? pc.captionPhotoUnavailable : connectionFailed ? pc.taskConnectionFailed : pc.existingWorkIsPreserved}</span>
            </div>
            {photoUnavailable && <Button asChild variant="outline"><Link ref={assetsLinkRef} aria-describedby="create-task-error" href={withLocation(`${base}/business/assets`, location)}>{copy[locale].workspaceBusiness.assets.brandAssets}</Link></Button>}
          </div>}
          <small>{fill(pc.scope, { scope: location === "all" ? pc.scopeAll : locations.find((l) => l.slug === location)?.name ?? location })}</small>
        </SectionCard>
      </section>
    </div>
  )
}
