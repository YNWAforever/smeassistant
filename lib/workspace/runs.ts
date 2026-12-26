import {
  ActionRunInFlightError,
  ActionRunUsageUncertainError,
  actionRunRepository,
  type ArtifactRepository,
  type ActionRunRepository,
  type FinishActionRunInput,
} from "@/lib/repositories/artifacts";
import { assetRepository } from "@/lib/repositories/assets";
import { visibleMetrics } from "./metrics";
import { offerRepository, type OfferRepository } from "@/lib/repositories/offers";
import { conflictingOfferFacts, offerPriceMismatch, requestsOfferChange, type OfferEvidence } from "@/lib/agents/offer-checks";
import { campaignCharacterLimit } from "@/lib/studio/campaign-length";
import { CampaignReplay } from "@/lib/repositories/studio-campaign-run";
import { CampaignError, parseCampaignCommand } from "@/lib/studio/campaign-command";
import type { CampaignCommand } from "@/lib/studio/types";
import type { PilotAiScope } from "@/lib/studio/pilot-ai";
import { assetLocationScope, assetUsableByAction } from "@/lib/workspace/assets";
import { inLocationScope, roleAtLeast, type Membership } from "@/lib/auth";
import {
  AGENTS,
  TASK_RUN_LLM_OPTIONS,
  computeCostUsd,
  isAgentKey,
  parseAgentOutput,
  type AgentContext,
  type AgentKey,
  type AgentOutput,
} from "@/lib/agents";
import { localized, resolveText } from "@/lib/domain";
import { llmComplete, llmCompleteDetailed, llmConfigured, llmTransportIdentity, type LLMUsage, type LLMOutcome } from "@/lib/llm";
import { runErrorLabel } from "@/lib/assistant/draft-failure";
import { checkAiBudget } from "@/lib/budgets/ai";
import { deriveFaqQuestions, profileFactFor } from "./faq-questions";
import { filterSelectedReviews, resolveBrandProvidedInputs, sampledReviewsFromRawData } from "./evidence-inputs";
import { canUseOffer, type Offer } from "./offers";
import { offerPromotionsEnabled } from "./offers-flag";
import { buildActionOverview, localeOf } from "./overview";
import { type SnapshotRecord } from "./snapshots";
import { isOfferTemplate, templateByKey, type TemplateKey } from "./templates";
import { gateBlockingInputs } from "./workflow-inputs";
import { blockingReviewWarnings, DRAFT_GROUNDING_VERSION, normalizeMerchantReviewOutput, scopeReviewReplyFacts, unconfirmedDraftBusinessFacts } from "@/lib/agents/draft-grounding";
import { unusableExistingReviewQuestion } from "@/lib/agents/review-source";
import { invokeProviderAttempt } from "./provider-attempt";

/**
 * One agent run for one action (CLAUDE.md §3.7 runtime, §3.2.3 POST
 * /api/actions/[id]/run). Routes supply verified membership; this module
 * resolves and checks persisted action/evidence scope before effects, runs
 * the agent with one retry, and persists the
 * `action_runs` transitions and token usage, and applies the needs_input /
 * version rules. Generation never touches `workspace_usage`, and a failed run
 * never overwrites an existing draft (a version is only created on success).
 */
export type RunErrorCode =
  "action_not_found" | "agent_unavailable" | "forbidden" | "ai_budget_reached" | "ai_accounting_pending" | "ai_paused" | "run_in_progress" | "provider_unconfigured" | "provider_usage_pending";

export class RunError extends Error {
  constructor(public readonly code: RunErrorCode) {
    super(code);
    this.name = "RunError";
  }
}

export interface RunAgentInput {
  actionId: string;
  actorId: string;
  membership: Membership;
  persistence?: Pick<ActionRunRepository, 'queue'|'start'|'finish'> & Partial<Pick<ActionRunRepository, 'prepareCampaign'>>;
  campaign?: CampaignCommand;
  assets?: Pick<ReturnType<typeof assetRepository>, "get">;
  /** Offer reads for offer-* templates (P4.1); defaults to offerRepository(). */
  offers?: Pick<OfferRepository, "get">;
  agentKey?: string | null;
  inputs?: Record<string, unknown> | null;
  locale: string;
  llm?: typeof llmComplete;
  llmDetailed?: typeof llmCompleteDetailed;
  llmReady?: () => boolean;
  now?: Date;
  ipHash?: string | null;
  /** Budget variables; defaults to process.env (tests pass their own). */
  budgetEnv?: Record<string, string | undefined>;
  /** Feature-flag variables (OFFER_PROMOTIONS_ENABLED); defaults to process.env. */
  featureEnv?: Record<string, string | undefined>;
  deferUsageSettlement?: (work: Promise<unknown>) => void;
}

export interface RunAgentResult {
  runId: string;
  state: CampaignReplay["state"];
  replayed?: boolean;
  versionId?: string;
  versionNo?: number;
  factsNeeded?: string[];
  error?: string;
  usagePending?: boolean;
}

/**
 * Inline agent-run budget, reconciled with the calling route's
 * `export const maxDuration` (120 s for /api/actions/[actionId]/run and
 * /api/actions). ROUTE_MAX_DURATION_MS is the platform's hard ceiling; the
 * agent may use everything except a reserve for persisting the terminal state,
 * because a run that gets killed before persistence.finish() is stranded at
 * 'running' with no reaper to clear it. MIN_ATTEMPT_MS stops us starting an
 * attempt so short it could only ever time out.
 */
export const ROUTE_MAX_DURATION_MS = 120_000;
export const FINALIZE_RESERVE_MS = 5_000;
export const MIN_ATTEMPT_MS = 8_000;
export const MAX_AGENT_ATTEMPTS = 2;
export const AGENT_RUN_BUDGET_MS = ROUTE_MAX_DURATION_MS - FINALIZE_RESERVE_MS;

const FRIENDLY_ERROR = localized(
  "The draft could not be generated this time. Your existing draft is unchanged — please try again in a moment.",
  "今次未能產生草稿，現有草稿沒有改動，請稍後再試。",
  "這次無法產生草稿，現有草稿未變動，請稍後再試。",
);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

/**
 * The action's own template decides which agent may run on it. A requested
 * agentKey is only ever accepted as confirmation of that template's agent --
 * previously any *registered* key was accepted, so a client could ask for,
 * say, menu_translation on a review-response action and the server would run
 * it, because isAgentKey() only checks membership of the global registry
 * (lib/agents/index.ts) and never compares against the template.
 */
function resolveAgentKey(
  requested: string | null | undefined,
  templateAgent: string | null,
): AgentKey {
  if (!templateAgent || !isAgentKey(templateAgent))
    throw new RunError("agent_unavailable");
  if (requested !== undefined && requested !== null && requested !== "" && requested !== templateAgent) {
    throw new RunError("agent_unavailable");
  }
  return templateAgent;
}

function addUsage(total: LLMUsage, next: LLMUsage | undefined, firstAttempt: boolean): LLMUsage {
  // The initial nulls mean no call yet. Once a call has unknown usage, a later
  // report cannot turn that missing amount into zero or a known total cost.
  if (firstAttempt) return next ? { ...next } : NO_USAGE;
  if (!next) return NO_USAGE;
  const add = (a: number | null, b: number | null) =>
    a === null || b === null ? null : a + b;
  return {
    inputTokens: add(total.inputTokens, next.inputTokens),
    outputTokens: add(total.outputTokens, next.outputTokens),
  };
}

/**
 * Moved to lib/workspace/evidence-inputs.ts so the detail page, the action
 * derivation and the agent all read the same bytes. Re-exported here because
 * this is the name existing callers import.
 */
export { sampledReviewsFromRawData };

export function snapshotEvidence(
  snapshot: SnapshotRecord | null,
): Record<string, unknown> {
  if (!snapshot) return { snapshot: null };
  return {
    snapshot: {
      observed_at: snapshot.observedAt,
      overall_score: snapshot.overallScore,
      coverage: snapshot.coverage,
      module_states: snapshot.moduleStates,
      metrics: visibleMetrics(snapshot.metrics),
      website_checks: snapshot.websiteChecks
        ? {
            evaluated: snapshot.websiteChecks.evaluated,
            passed: snapshot.websiteChecks.passed,
            // P2.2 item 10: the failing KEYS alone cannot ground a draft. Each
            // result already carries what was observed -- "57 chars", "2 h1",
            // the host -- and that is what lets `website_basics` write
            // current -> suggested and give the next scan something to
            // re-check per item. Passing checks travel too: the agent rewrites
            // the title whether or not a title currently exists.
            results: snapshot.websiteChecks.results.map((r) =>
              r.detail === undefined
                ? { key: r.key, pass: r.pass }
                : { key: r.key, pass: r.pass, observed: r.detail },
            ),
          }
        : null,
    },
  };
}

/**
 * `social_post` needs an approved asset or an explicit text-only decision
 * (Phase 4 item 4). Exported because the live assistant drafts the same agent
 * down a different path and must apply the identical rule -- when it did not,
 * the prompt told the model "an approved photo is attached" with alt text
 * "(not provided)" and invited it to describe a photo that did not exist.
 */
export async function socialAssetSatisfied(
  assets: Pick<ReturnType<typeof assetRepository>, "get">,
  workspaceId: string,
  provided: Record<string, unknown>,
  scope: { actionLocationId: string | null; locationScope: readonly string[] | null },
): Promise<boolean> {
  if (provided.text_only === true) return true;
  const assetId =
    typeof provided.asset_id === "string" ? provided.asset_id : null;
  if (!assetId) return false;
  const asset = await assets.get(workspaceId, assetId);
  if (asset?.rights_status !== "approved") return false;
  // Approved is not the whole rule: an id posted straight to the run route
  // could name another location's photo, or one an out-of-scope manager
  // cannot see. The picker applies the same predicate, but the picker is not
  // the authority (guardrail 9).
  return assetUsableByAction(asset, scope.actionLocationId, scope.locationScope);
}

/**
 * The confirmed offer an offer-* action may be drafted from (spec §2.2), or
 * null. It is looked up by the action's `offer_id` COLUMN, never by
 * `provided_inputs`, and only within the action's workspace. It is returned
 * only when the offer is confirmed, unexpired (`expired` is computed in SQL
 * on the workspace's own date), belongs to the action's location, and the
 * caller may use it there. Exported beside socialAssetSatisfied for reuse.
 */
export async function offerSatisfied(
  offers: Pick<OfferRepository, "get">,
  row: { workspace_id: string; location_id: string | null; offer_id: string | null },
  membership: Membership,
): Promise<Offer | null> {
  if (!row.offer_id) return null;
  const offer = await offers.get(row.workspace_id, row.offer_id);
  if (!offer || offer.workspaceId !== row.workspace_id) return null;
  if (offer.status !== "confirmed" || offer.expired) return null;
  if (offer.locationId !== row.location_id) return null;
  return canUseOffer(membership, offer.locationId) ? offer : null;
}

/**
 * The `offer` evidence block the promotion_copy agent reads (spec §2.3). The
 * photo alt text is passed in only when the linked asset is rights-approved
 * and usable by the action; the caller decides that.
 */
export function offerEvidence(offer: Offer, photoAltText: string | null): OfferEvidence {
  return {
    title: offer.title,
    details: offer.details,
    terms: offer.terms,
    price: offer.priceAmount !== null && offer.currency !== null ? { amount: offer.priceAmount, currency: offer.currency } : null,
    valid_from: offer.validFrom,
    valid_until: offer.validUntil,
    claims: offer.claims,
    photo_alt_text: photoAltText,
  };
}

/** The linked asset's alt text, only when it is rights-approved and usable by the action. */
async function offerPhotoAltText(
  assets: Pick<ReturnType<typeof assetRepository>, "get">,
  offer: Offer,
  actionLocationId: string | null,
  membership: Membership,
): Promise<string | null> {
  if (!offer.assetId) return null;
  const asset = await assets.get(offer.workspaceId, offer.assetId);
  if (asset?.rights_status !== "approved") return null;
  if (!assetUsableByAction(asset, actionLocationId, assetLocationScope(membership))) return null;
  return asset.alt_text?.trim() ? asset.alt_text : null;
}

function mergeLists(...lists: string[][]): string[] {
  return [...new Set(lists.flat())];
}

/** The task's approved_claim answer, trimmed, as a one-item list (empty when blank or absent). */
export function typedApprovedClaim(provided: Readonly<Record<string, unknown>>): string[] {
  const value = provided.approved_claim;
  return typeof value === "string" && value.trim() ? [value.trim()] : [];
}

/**
 * Inputs the scan or the workspace already answers, so the owner is not asked
 * for them. The live assistant applies the same rule down its own path.
 */
export async function satisfiedInputs(
  ctx: Pick<AgentContext, "sampledReviews">,
  extra: { asset?: () => Promise<boolean> },
): Promise<Set<string>> {
  const satisfied = new Set<string>();
  if (ctx.sampledReviews?.length) satisfied.add("reviews_without_response");
  if (extra.asset && (await extra.asset())) satisfied.add("asset_or_text_only");
  return satisfied;
}

/** Resolve persisted scope and evidence before any input, run, or model effect. */
export async function resolveActionRunContext(
  db: ArtifactRepository,
  actionId: string,
  membership: Membership,
  actorId = membership?.userId,
) {
  if (
    !membership ||
    membership.userId !== actorId ||
    !roleAtLeast(membership.role, "manager")
  )
    throw new RunError("forbidden");
  const scope = await db.actionScope(actionId);
  if (!scope) throw new RunError("action_not_found");
  if (
    scope.workspaceId !== membership.workspaceId ||
    !inLocationScope(membership, scope.locationId)
  )
    throw new RunError("forbidden");
  const row = (
    await db.assistantActions(scope.workspaceId, { ids: [actionId] })
  )[0];
  if (
    !row ||
    row.id !== actionId ||
    row.workspace_id !== scope.workspaceId ||
    row.location_id !== scope.locationId
  )
    throw new RunError("action_not_found");
  const snapshot = row.source_snapshot_id
    ? await db.assistantSnapshot(scope.workspaceId, row.source_snapshot_id)
    : await db.assistantLatestSnapshot(scope.workspaceId, scope.locationId);
  if (
    row.source_snapshot_id &&
    (!snapshot || snapshot.id !== row.source_snapshot_id)
  )
    throw new RunError("action_not_found");
  if (
    snapshot &&
    (snapshot.workspaceId !== scope.workspaceId ||
      (scope.locationId && snapshot.locationId !== scope.locationId))
  )
    throw new RunError("action_not_found");
  if (snapshot && !inLocationScope(membership, snapshot.locationId))
    throw new RunError("forbidden");
  return { row, snapshot, scope };
}

const NO_USAGE: LLMUsage = { inputTokens: null, outputTokens: null };

export async function runAgentForAction(
  db: ArtifactRepository,
  input: RunAgentInput,
): Promise<RunAgentResult> {
  if (input.campaign === undefined) return executeActionRun(db, input);
  if (input.inputs !== undefined || input.agentKey !== undefined) throw new CampaignError("invalid_campaign");
  try {
    return await executeActionRun(db, { ...input, campaign: parseCampaignCommand(input.campaign) });
  } catch (error) {
    // Either preflight or queue may see a committed request. Never restart it.
    if (!(error instanceof CampaignReplay)) throw error;
    return {
      runId: error.runId, state: error.state, replayed: true,
      ...(error.versionId && { versionId: error.versionId, versionNo: error.versionNo }),
      ...(error.factsNeeded && { factsNeeded: error.factsNeeded }),
      ...(error.failure && { error: error.failure }),
      ...(error.usagePending && { usagePending: true }),
    };
  }
}

async function executeActionRun(db: ArtifactRepository, input: RunAgentInput): Promise<RunAgentResult> {
  const now = input.now ?? new Date(), locale = localeOf(input.locale);
  const deadline = Date.now() + AGENT_RUN_BUDGET_MS;
  const { row, snapshot } = await resolveActionRunContext(
    db,
    input.actionId,
    input.membership,
    input.actorId,
  );
  let template;
  try {
    template = templateByKey(row.template_key as TemplateKey);
  } catch {
    throw new RunError("agent_unavailable");
  }
  // P4.1 rollback: with the flag off, an offer action that already exists
  // stays listed but drafts nothing new -- refused before the budget read, any
  // offer read, run row or model call, so a refusal leaves nothing behind.
  // Approve and export of existing versions stay allowed (the owner's boundary
  // over drafts already written; the SQL freshness guard still applies).
  if (isOfferTemplate(template) && !offerPromotionsEnabled(input.featureEnv)) throw new RunError("agent_unavailable");
  const agentKey = resolveAgentKey(input.agentKey, template.agentKey),
    agent = AGENTS[agentKey];
  const persistence = input.persistence ?? actionRunRepository();
  const { campaign } = input;
  let prepared: Awaited<ReturnType<ActionRunRepository["prepareCampaign"]>> | undefined;
  if (campaign) {
    if (!isOfferTemplate(template) || agentKey !== "promotion_copy" || template.channel !== campaign.channel ||
        row.offer_id !== campaign.offerId || !persistence.prepareCampaign) throw new CampaignError("forbidden");
    prepared = await persistence.prepareCampaign({ actionId: row.id, actorId: input.actorId, command: campaign });
  }
  // P3.5a: the AI spend budget, before preparing the prompt, run row or model
  // call. A refusal leaves nothing behind, so no queued run can strand.
  const budget = await checkAiBudget(() => db.aiSpend24h(row.workspace_id), { entry: "ai_run" }, input.budgetEnv);
  if (!budget.allowed) throw new RunError(budget.scope === "ai_paused" ? "ai_paused"
    : budget.scope === "ai_usage_unknown" ? "provider_usage_pending" : "ai_budget_reached");
  const [workspace, brand, locations] = await Promise.all([
    db.assistantWorkspace(row.workspace_id),
    // A missing Studio voice is a question, not permission to initialize a profile.
    db.assistantBrand(row.workspace_id, campaign ? undefined : input.actorId),
    db.assistantLocations(row.workspace_id),
  ]);
  // P2.3 item 11: the FAQ + JSON-LD template asks for three owner_fact_*
  // inputs, but a blank "Owner fact N" box told neither the owner nor the
  // model which customer question was actually unanswered. Derived from the
  // same evidence that created the action (failing website checks, un-cited
  // AEO queries); a brand fact already on file for one of these questions
  // prefills it, so the owner is not asked to retype what they already saved.
  const faqQuestions =
    agentKey === "faq_jsonld" && snapshot
      ? deriveFaqQuestions({
          failingWebsiteChecks: (snapshot.websiteChecks?.results ?? []).filter((r) => !r.pass).map((r) => r.key),
          aeoQueries: await db.assistantAeoQueries(row.workspace_id, snapshot.jobId),
        })
      : [];
  const brandFacts = asRecord(brand?.facts);
  const faqPrefill: Record<string, string> = {};
  for (const question of faqQuestions) {
    const stored = profileFactFor(brandFacts, question);
    if (stored) faqPrefill[question.key] = stored;
  }
  // Server-resolved brand facts (brand_voice, language, approved_claim -- P2.3
  // item 16) and any FAQ prefill fill in first; the owner's own stored
  // answers and anything submitted this run always take precedence over them.
  let provided: Record<string, unknown> = campaign ? {} : {
    ...resolveBrandProvidedInputs({ voice: brand?.voice ?? "warm", languages: asStrings(brand?.languages), approvedClaims: asStrings(brand?.approved_claims) }),
    ...faqPrefill,
    ...asRecord(row.provided_inputs),
    ...input.inputs,
  };
  const location = locations.find((l) => l.id === row.location_id) ?? null;
  // P4.1: an offer-* template reads its offer ONCE, here, and uses that one
  // object for the prompt, the gate and the version binding. If the owner edits
  // the offer while the draft is generating, the version still records the
  // revision this run read, so approval answers offer_changed.
  const offerTemplate = isOfferTemplate(template);
  const assets = input.assets ?? assetRepository();
  const offer = prepared ? prepared.offer : offerTemplate
    ? await offerSatisfied(
        input.offers ?? offerRepository(),
        { workspace_id: row.workspace_id, location_id: row.location_id, offer_id: row.offer_id ?? null },
        input.membership,
      )
    : null;
  const offerBlock = offer ? offerEvidence(offer, await offerPhotoAltText(assets, offer, row.location_id, input.membership)) : null;
  // P2.2 requires "selected-review replies": the owner picks which unanswered
  // reviews to answer. `provided_inputs.selected_reviews` carries only KEYS --
  // the review text is still rebuilt from stored evidence here, so the choice
  // can narrow the sample but never widen or replace it.
  const sampledReviews =
    agentKey === "review_reply" && snapshot
      ? filterSelectedReviews(
          sampledReviewsFromRawData(
            await db.assistantReviewData(row.workspace_id, snapshot.jobId),
          ),
          provided.selected_reviews,
        )
      : undefined;
  let ctx: AgentContext = {
    locale,
    market: workspace?.market?.toLowerCase() === "tw" ? "tw" : "hk",
    brand: {
      revisionId:brand?.current_revision_id ?? null,
      voice: brand?.voice ?? (campaign ? "(not supplied)" : "warm"),
      // An offer's claims and prohibited terms count for this run only (spec
      // §2.3), so the shared unconfirmed_claim / unexpected_link checks accept
      // the offer's own claims and the prohibited-term checks see its terms.
      // A claim the owner typed into this task's "Approved claim" field is
      // approved for this run, so the draft doesn't ask them to confirm what
      // they just confirmed (website-basics run, 2026-12-12). Only an editor
      // can save inputs, and the draft still needs confirming before use.
      // Review replies are left out: scopeReviewReplyFacts rebuilds their
      // claims from the current brand only, and a saved claim from an older
      // revision must not come back as approved (Codex review on #219).
      approvedClaims: mergeLists(asStrings(brand?.approved_claims), offer?.claims ?? [], agentKey === "review_reply" ? [] : typedApprovedClaim(provided)),
      prohibitedTerms: mergeLists(asStrings(brand?.prohibited_terms), offer?.prohibitedTerms ?? []),
      languages: asStrings(brand?.languages),
      facts: asRecord(brand?.facts),
    },
    location: {
      name: agentKey === "review_reply" ? workspace?.business_name ?? "Workspace" : location?.name ?? workspace?.business_name ?? "Workspace",
      ...(agentKey === "review_reply" ? {} : { businessName: workspace?.business_name ?? null, address: location?.address ?? null, district: location?.district ?? null }),
    },
    action: buildActionOverview(
      { ...row, provided_inputs: provided },
      {
        location: location
          ? {
              id: location.id,
              slug: location.slug,
              name: localized(location.name, location.name),
            }
          : null,
        latestRun: null,
        latestVersion: null,
      },
    ),
    evidence: {
      ...(!campaign && snapshotEvidence(snapshot)),
      // Read by the faq_jsonld agent so its task text can pair each
      // owner_fact_N answer with the actual question it answers, instead of
      // asking the model to invent one to fit an unlabelled fact.
      ...(faqQuestions.length ? { faq_questions: faqQuestions.map((q) => ({ key: q.key, question: resolveText(q.question, locale) })) } : {}),
      ...(offerBlock ? { offer: offerBlock } : {}),
    },
    ...(campaign && { campaign: {
      brief: campaign.brief, voice: campaign.voice, refinement: campaign.refinement,
      ...(prepared?.baseBody && { baseBody: prepared.baseBody }),
    } }),
    providedInputs: provided,
    sampledReviews,
    ...(agentKey === "review_reply" ? {
      draftGrounding: {
        businessName: workspace?.business_name ?? "Workspace",
        asOf: now.toISOString(),
        sourceLocation: { id: row.location_id ?? snapshot?.locationId ?? null, name: (location ?? locations.find(item => item.id === snapshot?.locationId))?.name ?? "Workspace" },
        revisionSource: null,
      },
    } : {}),
  };
  ctx = scopeReviewReplyFacts(ctx, locations.length > 1);
  provided = ctx.providedInputs;

  // The pre-model gate (P4.4), decided before the run row exists so a failing
  // satisfier read cannot strand a queued run. A confirmed fact or evidence
  // input the template needs ends the run as needs_input before any model call.
  // It reads the template's typed inputs, not the row's persisted
  // required_inputs, so an action created before a template gained an input is
  // still gated. The approved-asset rule is satisfier-authoritative: a
  // persisted asset_or_text_only value never counts, only the server's own
  // check does. Evidence (reviews_without_response) is answered by the scanned
  // sample or by owner-typed text, which the prompt labels owner-supplied.
  const satisfied = await satisfiedInputs(
    ctx,
    template.inputs.some((i) => i.key === "asset_or_text_only")
      ? {
          asset: () =>
            socialAssetSatisfied(assets, row.workspace_id, provided, {
              actionLocationId: row.location_id,
              locationScope: assetLocationScope(input.membership),
            }),
        }
      : {},
  );
  if (offer) satisfied.add("offer_id");
  const blocking = gateBlockingInputs(template, provided, satisfied);
  if (campaign && offerBlock) {
    if (!campaign.voice && !brand?.voice?.trim()) blocking.push("brand_voice");
    const preferences = [...Object.values(campaign.brief), campaign.refinement];
    if (preferences.some(text => text && requestsOfferChange(text, offerBlock))) blocking.push("offer_change_required");
  }

  if (!blocking.length && !(input.llmReady ?? (() => Boolean(input.llm || input.llmDetailed) || llmConfigured()))()) {
    throw new RunError("provider_unconfigured");
  }

  const transport = input.llm || input.llmDetailed ? null : llmTransportIdentity();
  const model = transport?.model ?? (process.env.LLM_MODEL || null);
  // F-14: a live run for this action ends the request here, before any model
  // call or second draft; the owner sees the first run's result on refresh.
  const runId = await persistence.queue({
    actionId: row.id,
    actorId: input.actorId,
    agentKey,
    input: {
      agent_key: agentKey,
      provided_inputs: provided,
      snapshot_id: campaign ? null : snapshot?.id ?? null,
      ...(campaign && { campaign }),
      brand_revision_id:ctx.brand.revisionId ?? null,
      ...(ctx.draftGrounding ? { grounding_policy_version: DRAFT_GROUNDING_VERSION } : {}),
      prompt_version: agent.promptVersion,
      locale,
      ...(offer ? { offer_id: offer.id, offer_revision: offer.revision } : {}),
    },
    promptVersion: agent.promptVersion,
    model,
    now,
    ...(input.inputs && Object.keys(input.inputs).length
      ? { providedInputs: provided }
      : {}),
  }).catch((error: unknown) => {
    if (error instanceof ActionRunInFlightError) throw new RunError("run_in_progress");
    if (error instanceof ActionRunUsageUncertainError) throw new RunError("provider_usage_pending");
    throw error;
  });
  const attribution = {
    runId,
    actorId: input.actorId,
    locale,
    ipHash: input.ipHash,
  };
  await persistence.start(attribution);
  const pilotAi: PilotAiScope | undefined = campaign ? {
    workspaceId: row.workspace_id,
    actorId: input.actorId,
    purpose: "campaign_generate",
    conversationId: campaign.conversationId,
    runId,
    providerSessionId: runId,
  } : undefined;
  if (blocking.length) {
    return persistence.finish({
      ...attribution,
      usage: { inputTokens: 0, outputTokens: 0 },
      costUsd: 0,
      output: null,
      factsNeeded: blocking,
      ...(offer && { offerRevision: offer.revision }),
      finishedAt: new Date(),
    });
  }
  // Until a provider attempt starts, no model work has happened. The first
  // outcome (or thrown transport) replaces this with measured or unknown usage.
  let usage: LLMUsage = { inputTokens: 0, outputTokens: 0 };
  let offerIssue: FinishActionRunInput["offerIssue"];
  let lengthCorrection: FinishActionRunInput["lengthCorrection"];
  let output: AgentOutput | null = null,
    reason: string | undefined,
    attempts = 0;
  try {
    const limit = campaign && campaignCharacterLimit(campaign);
    let overrun: { limit: number; original: number } | undefined;
    let prompt = agent.buildPrompt(ctx);
    if (limit) prompt += `\nThe entire body must be at most ${limit} characters, including spaces, newlines, emoji and hashtags. Keep the price, dates and all terms. Remove optional wording first.`;
    // The route runs this inline under maxDuration (ROUTE_MAX_DURATION_MS).
    // An old fixed "two attempts, 45 s each" loop once asked for 90 s of model
    // time inside a 60 s function: the platform killed the handler mid-second-attempt and
    // persistence.finish() never ran, leaving the action_run stranded at
    // 'running' forever (nothing writes the 'timed_out' state). Attempts are
    // now bounded by what is actually left of the budget, and finalization
    // time is reserved so the terminal state is always recorded.
    // AGENT_RUN_BUDGET_MS already excludes the finalization reserve.
    for (let attempt = 0; attempt < MAX_AGENT_ATTEMPTS && !output; attempt += 1) {
      const remaining = deadline - Date.now();
      if (remaining < MIN_ATTEMPT_MS) {
        // Out of budget: stop here so the run finishes as a real terminal
        // failure the owner can retry, rather than being cut off mid-flight.
        if (!reason) reason = "action_run_timeout";
        break;
      }
      let outcome: LLMOutcome;
      attempts += 1;
      try {
        const options = {
          ...TASK_RUN_LLM_OPTIONS,
          ...(campaign && { directDraft: true }),
          timeoutMs: Math.min(TASK_RUN_LLM_OPTIONS.timeoutMs, remaining),
          // One conversation per run: both attempts share the provider session.
          sessionId: String(runId),
          usageSettlementTimeoutMs: Math.min(remaining, TASK_RUN_LLM_OPTIONS.timeoutMs + 5_000),
          deferUsageSettlement: input.deferUsageSettlement,
        };
        outcome = await invokeProviderAttempt({
          persistence, attribution: { ...attribution, workspaceId: row.workspace_id },
          model, options, provider: transport?.provider, pilotAi,
          call: async observedOptions => {
            // The attempt recorder has admitted dispatch. Retain the retry
            // even if its transport or usage reporting subsequently fails.
            if (overrun) lengthCorrection = { ...overrun, final: null, corrected: false };
            if (input.llm) {
              const result = await input.llm(prompt, observedOptions);
              return result ? { ok: true, result } : { ok: false, code: "no_model_output", retryable: false };
            }
            const completion = await (input.llmDetailed ?? llmCompleteDetailed)(prompt, observedOptions);
            if (!completion.ok && (completion.code === "ai_paused" || completion.code === "provider_unconfigured")) {
              lengthCorrection = undefined;
            }
            return completion;
          },
        });
      } catch {
        // A transport rejection can recover, but its unreported charge remains
        // unknown even when the next completion reports both token counts.
        usage = addUsage(usage, undefined, attempt === 0);
        reason = "beginProviderAttempt" in persistence ? "usage_record_failed" : "action_run_failed";
        break;
      }
      usage = addUsage(usage, outcome.ok ? outcome.result.usage : outcome.usage, attempt === 0);
      if (!outcome.ok) {
        if (outcome.code === "ai_accounting_pending" || outcome.code === "ai_budget_reached" || outcome.code === "ai_paused") {
          reason = outcome.code;
          break;
        }
        reason = outcome.usagePending ? "provider_usage_pending" : outcome.code;
        // A 429 without a positive provider-supplied retry window must not
        // trigger an immediate second request that can deepen the rate limit.
        if (outcome.code === "provider_rate_limited" && (outcome.retryAfterSeconds ?? 0) <= 0) break;
        if (outcome.usagePending || !outcome.usage || outcome.usage.inputTokens === null || outcome.usage.outputTokens === null
            || !outcome.retryable || attempt + 1 >= MAX_AGENT_ATTEMPTS) break;
        const delay = (outcome.retryAfterSeconds ?? 0) * 1000;
        if (delay + MIN_ATTEMPT_MS > deadline - Date.now()) break;
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      output = parseAgentOutput(outcome.result.text, agent.outputSchema);
      reason = output ? undefined : "invalid_output";
      if (output && limit && !output.facts_needed.length) {
        const length = Array.from(output.body).length;
        if (lengthCorrection) {
          lengthCorrection.final = length;
          lengthCorrection.corrected = length <= limit;
        }
        if (length > limit) {
          // Use only the existing validation retry, deadline and accounting. Never truncate offer terms.
          overrun = { limit, original: length };
          output = null;
          reason = "campaign_too_long";
          prompt += `\nThe previous body had ${length} characters. Rewrite more concisely within ${limit} characters, without changing any offer facts.`;
        }
      }
      if (!output && (outcome.result.usage.inputTokens === null || outcome.result.usage.outputTokens === null)) {
        reason = "provider_usage_pending";
        break;
      }
    }
    if (output && template.key === "local-seo-brief" && output.facts_needed.length) {
      // The local SEO brief deliberately has no owner-input form. Keep a usable
      // partial draft and surface model-reported evidence gaps as limitations;
      // otherwise fail closed rather than leaving an empty needs_input action.
      if (!output.body.trim()) {
        reason = "invalid_output";
        output = null;
      } else {
        output = {
          ...output,
          facts_needed: [],
          warnings: [...new Set([...output.warnings, ...output.facts_needed])],
        };
      }
    }
    if (output) {
      if (unusableExistingReviewQuestion(ctx, output)) {
        reason = "invalid_output";
        output = null;
      }
    }
    if (output) {
      output = normalizeMerchantReviewOutput(ctx, {
        ...output,
        warnings: [...output.warnings, ...agent.acceptance(ctx, output)],
      });
      if (campaign && offerBlock && !output.facts_needed.length) {
        const text = `${output.title}\n${output.body}\n${output.alt_text ?? ""}`;
        // The exported body must stand alone, even if the title mentions the price.
        if (offerPriceMismatch(output.body, offerBlock) || offerPriceMismatch(text, offerBlock) ||
            output.warnings.includes("offer_price_mismatch")) offerIssue = "offer_price_mismatch";
        else if (output.warnings.includes("offer_dates_missing") || conflictingOfferFacts(text, offerBlock)) offerIssue = "offer_dates_missing";
        else if (output.warnings.includes("offer_prohibited_term")) offerIssue = "offer_prohibited_term";
      }
      if (offerIssue) {
        reason = "offer_conflict";
        output = null;
      } else if (unconfirmedDraftBusinessFacts(ctx, output).length || blockingReviewWarnings(ctx, output.warnings).length) {
        reason = "unconfirmed_business_fact";
        output = null;
      }
    }
    // Keep a budget-exhaustion reason: it is a different, retryable story from
    // "the model answered but the answer did not validate".
    else if (!reason) reason = "invalid_output";
  } catch {
    reason = "action_run_failed";
    output = null;
  }
  if (reason) {
    // Metadata only (never prompt or output text): without this line a failed
    // draft left no trace in the runtime logs, so neither the owner's retry nor
    // the team could tell a timeout from an empty answer.
    console.error("[agent-run] failed", {
      runId: String(runId),
      agentKey,
      templateKey: template.key,
      reason,
      attempts,
      elapsedMs: Date.now() - (deadline - AGENT_RUN_BUDGET_MS),
      outputTokens: usage.outputTokens,
    });
  }
  // Persistence is outside the model catch: a rollback must surface as unavailable,
  // never a false succeeded/failed terminal result or a second finish attempt.
  const finished = await persistence.finish({
    ...attribution,
    usage,
    costUsd: computeCostUsd(usage),
    output,
    ...(offerIssue && { offerIssue }),
    ...(lengthCorrection && { lengthCorrection }),
    ...(reason ? { error: reason === "offer_conflict" || reason === "ai_accounting_pending" ? reason :
      runErrorLabel(locale, reason) === reason ? FRIENDLY_ERROR[locale] : runErrorLabel(locale, reason), reason } : {}),
    ...(offer ? { offerRevision: offer.revision } : {}),
    finishedAt: new Date(),
  });
  if (reason === "ai_accounting_pending") throw new RunError("ai_accounting_pending");
  return finished;
}
