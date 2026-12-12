import { copy, type PrototypeLocale } from "@/lib/copy";
import { DISPLAY_PHASE_KEYS, type DisplayPhaseKey } from "@/lib/copy-workspace-keys";
import {
  isLocalizedText,
  localized,
  type ActionState,
  type ApprovalState,
  type Capability,
  type DeliveryState,
  type FactType,
  type LocalizedText,
  type MeasurementState,
  type Priority,
  type RunState,
} from "@/lib/domain";
import { freshnessText } from "./actions";
import { recordedFindingEvidence } from "./action-evidence";
import type { PriorityFactor } from "./priority";
import { findTemplate, type TemplateDelivery, type TemplateKey } from "./templates";
import { gateBlockingInputs } from "./workflow-inputs";

export { DISPLAY_PHASE_KEYS };
export type { DisplayPhaseKey };

/** What the list and detail pages render (CLAUDE.md §3.4). */
export interface ActionOverview {
  id: string;
  templateKey: TemplateKey;
  capability: Capability;
  /**
   * How this template is finished (P2.1 item 6 / P2.2 item 12). `checklist` and
   * `system` templates have no agent, so a page that offers "Generate a draft"
   * for them can only ever 409. `null` means the persisted row names a template
   * this build no longer declares -- treated as "no agent" everywhere, which
   * fails closed rather than offering a control that cannot succeed.
   */
  delivery: TemplateDelivery | null;
  location: { id: string | null; slug: string; name: LocalizedText };
  title: LocalizedText;
  summary: LocalizedText;
  evidence: { factType: FactType; source: string; value: string; detail: LocalizedText; observedAt: string; freshness: LocalizedText; followUpOfActionId?: string };
  priority: Priority;
  priorityFactors: Array<{ key: string; label: LocalizedText; points: number }>;
  effortMinutes: number;
  requiredInputs: string[];
  missingInputs: string[];
  /**
   * The subset of missing inputs a run cannot proceed without: confirmed facts and
   * evidence, read from the workflow contract (not the persisted row). Preferences
   * are never blocking.
   */
  blockingInputs: string[];
  /**
   * Required keys the scan already answers, so the UI can show the evidence
   * instead of an empty form. Optional: only the detail page passes the context
   * that populates it, and every other caller keeps its current shape.
   */
  evidenceInputs?: string[];
  assignee?: { id: string; name: string };
  dueAt?: string;
  actionState: ActionState;
  runState: RunState;
  approvalState: ApprovalState;
  deliveryState: DeliveryState;
  measurementState: MeasurementState;
  /** A non-retracted owner assertion exists for this action. */
  applied: boolean;
  /** ISO timestamp of that assertion, for the "you marked this applied on {date}" line. */
  appliedOn: string | null;
  /** An independent (`source: 'verified'`) check confirmed this action on the live site. Never derived from an owner assertion. */
  verified: boolean;
  /** ISO timestamp of that verification. */
  verifiedOn: string | null;
  displayPhase: LocalizedText;
  displayPhaseKey: DisplayPhaseKey;
  latestVersion?: { id: string; versionNo: number; approvalState: ApprovalState; deliveryState: DeliveryState };
  createdAt: string;
  updatedAt: string;
}

export interface ActionRow {
  id: string;
  workspace_id: string;
  location_id: string | null;
  template_key: string;
  source: string;
  source_finding_keys: string[];
  title: unknown;
  summary: unknown;
  evidence: unknown;
  priority: Priority;
  priority_score: number | string;
  priority_factors: unknown;
  effort_minutes: number;
  required_inputs: unknown;
  provided_inputs: unknown;
  /** Selected by ACTION_COLUMNS; optional so existing fixtures keep compiling. */
  source_snapshot_id?: string | null;
  /**
   * The confirmed offer an offer-* action promotes (P4.1). Selected by
   * ACTION_COLUMNS; optional so existing fixtures keep compiling, and an absent
   * value reads as null (no offer).
   */
  offer_id?: string | null;
  assignee_user_id: string | null;
  due_at: string | null;
  action_state: ActionState;
  measurement_state: MeasurementState;
  capability: Capability;
  created_at: string;
  updated_at: string;
}

export interface ActionOverviewContext {
  location: { id: string | null; slug: string; name: LocalizedText } | null;
  latestRun: { state: RunState } | null;
  /**
   * `first_exported_at` (a pre-0014 column) tells a cancelled Google reply on
   * an exported version from one on a never-exported version (P4.6). Optional:
   * callers that build overviews without a version leave it out.
   */
  latestVersion: { id: string; version_no: number; approval_state: ApprovalState; delivery_state: DeliveryState; first_exported_at?: string | null } | null;
  assignee?: { id: string; name: string } | null;
  /** Clock for the freshness label; defaults to the current time. */
  now?: Date;
  /**
   * The shop profile's first approved claim, the value a run copies into
   * `provided_inputs.approved_claim`. A saved claim counts as the owner's
   * answer only when this was looked up and differs from it; null means the
   * profile has no claim. Left out (undefined) means "not looked up", and then
   * a saved claim never counts, as before.
   */
  brandApprovedClaim?: string | null;
  /** Required keys the scan already answers for THIS action (detail page only). */
  scanSatisfiedInputs?: readonly string[];
  /**
   * A live (non-retracted) owner assertion, if the caller looked one up.
   * Optional because only the page builders (`overviewsFor`) query
   * action_applications; the assistant and run paths do not, and adding the
   * query there would cost a round trip no current consumer reads. So the
   * `?? false` default means "not looked up", NOT "not applied" -- any future
   * consumer that reads `applied` off an overview built outside
   * `overviewsFor` must supply it here first, or it will trust a confident
   * `false` that was never checked.
   *
   * `lib/assistant/live.ts` and `lib/workspace/runs.ts` both build overviews
   * without this field, so both silently produce `applied: false`. For
   * `applied` that reads as "we did not ask the owner" -- a safe understatement.
   */
  applied?: boolean;
  appliedOn?: string | null;
  /**
   * Same "not looked up" caveat as `applied` above, for the independent
   * `verified` source -- but worse here: `lib/assistant/live.ts` and
   * `lib/workspace/runs.ts` build overviews without this field too, so they
   * also silently produce `verified: false`. For `applied` the silent
   * default is a safe understatement ("we did not ask"); for `verified` the
   * same silent `false` downgrades an independent, stronger claim to "not
   * yet confirmed" -- an overstated absence, not an understated one. Any
   * future consumer reading `verified` off an overview built outside
   * `overviewsFor` must supply it here first, or it will trust a confident
   * `false` that was never checked.
   */
  verified?: boolean;
  verifiedOn?: string | null;
}

export function displayPhaseKey(input: {
  capability: Capability;
  actionState: ActionState;
  runState: RunState | null;
  approvalState: ApprovalState | null;
  deliveryState: DeliveryState;
  measurementState: MeasurementState;
  applied: boolean;
  verified: boolean;
  /** The version was exported at least once (`first_exported_at` set). */
  exported?: boolean;
  /** The owner saved at least one required input on this task (QA F-05). */
  hasOwnerAnswers?: boolean;
}): DisplayPhaseKey {
  // P4.6: deleting a Google reply leaves the version `cancelled` only when it
  // was never exported (cancel_published_reply restores 'exported' otherwise);
  // either way the phase falls back to the export state.
  const exported = input.exported === true || input.deliveryState === "exported";
  const deliveryState: DeliveryState =
    input.deliveryState === "cancelled" ? (exported ? "exported" : "export_ready") : input.deliveryState;
  if (input.capability === "Requires connection") return "requires_connection";
  if (input.actionState === "needs_input") return "needs_input";
  if (input.runState === "queued" || input.runState === "running") return "generating";
  // QA F-05: a draft that failed before any version exists is not
  // "Recommended" -- the owner tried; say so and invite another go. With a
  // saved version the draft below still stands, so this waits for none.
  if (input.approvalState === null && (input.runState === "failed" || input.runState === "timed_out")) return "draft_failed";
  if (input.approvalState === "draft") return "draft_ready";
  if (input.approvalState === "changes_requested") return "changes_requested";
  if (input.approvalState === "approved" && deliveryState === "export_ready") return "approved_export_ready";
  // The owner says this is live and no comparable scan has judged it yet --
  // a real place in the loop that previously had no label. Above `exported`
  // deliberately: deliveryState stays 'exported' for that version once a
  // draft is exported, so placing this after it would make the owner's assertion
  // invisible on exactly the drafted-action path that carries a version
  // reference. Applied is further along the loop than exported, and the
  // `!== "measured"` guard still defers to the scan's own verdict.
  // Above `applied`: an independent check beats the owner's own report, the
  // same order strongestBasis uses for attribution. Still below `measured`,
  // which is the scan's verdict on the effect rather than on the change.
  if (input.verified && input.measurementState !== "measured") return "verified";
  if (input.applied && input.measurementState !== "measured") return "applied";
  // P4.6 Google publishing sits with exported: one delivery state at a time,
  // so their mutual order is moot; applied/verified outrank all three alike.
  // `publishing` is uncertain (the PUT may or may not have landed).
  if (deliveryState === "publishing") return "publishing_to_google";
  if (deliveryState === "published") return "published_on_google";
  if (deliveryState === "exported") return "exported";
  if (input.measurementState === "awaiting_comparable_scan") return "awaiting_comparable_scan";
  if (input.measurementState === "measured") return "measured";
  // QA F-05: answers are in and the next move is drafting, not starting.
  if (input.approvalState === null && input.hasOwnerAnswers) return "answers_saved";
  return "recommended";
}

export function displayPhaseText(key: DisplayPhaseKey): LocalizedText {
  return { en: copy.en.workspace.phases[key], "zh-HK": copy["zh-HK"].workspace.phases[key], "zh-TW": copy["zh-TW"].workspace.phases[key] };
}

function factorLabel(key: string): LocalizedText {
  const k = key as keyof typeof copy.en.workspace.factors;
  return {
    en: copy.en.workspace.factors[k] ?? key,
    "zh-HK": copy["zh-HK"].workspace.factors[k] ?? key,
    "zh-TW": copy["zh-TW"].workspace.factors[k] ?? key,
  };
}

function text(value: unknown, fallback: LocalizedText): LocalizedText {
  return isLocalizedText(value) ? value : fallback;
}

const ALL_LOCATIONS = localized("All locations", "所有地點");

/**
 * Inputs only the owner types. Starting a run also writes brand-derived keys
 * (brand_voice, language, approved_claim) into provided_inputs, so "any
 * provided key" would call an untouched task "answers saved". approved_claim
 * is decided separately: it counts only when the caller passed the profile's
 * claim (ctx.brandApprovedClaim) and the saved value differs from it.
 * Choice markers (asset_or_text_only, offer_id) and google_account_owner are
 * not typed answers either. See SERVER_RESOLVABLE_INPUT_KEYS in
 * evidence-inputs.ts for which keys are owner knowledge.
 */
const OWNER_TYPED_INPUT_KEYS = new Set(["menu_items", "reviews_without_response", "cta_link", "channel", "alt_text"]);

function isOwnerTypedInput(key: string): boolean {
  return key.startsWith("owner_fact_") || OWNER_TYPED_INPUT_KEYS.has(key);
}

export function buildActionOverview(row: ActionRow, ctx: ActionOverviewContext): ActionOverview {
  // No run row means nothing has been generated yet: `runState` reports
  // "queued" for the UI's rollup, but the phase derivation must not read it
  // as "generating", so it sees null instead.
  const runState: RunState = ctx.latestRun?.state ?? "queued";
  const approvalState: ApprovalState | null = ctx.latestVersion?.approval_state ?? null;
  const deliveryState: DeliveryState = ctx.latestVersion?.delivery_state ?? "not_requested";
  const required = Array.isArray(row.required_inputs) ? (row.required_inputs as string[]) : [];
  const provided = row.provided_inputs && typeof row.provided_inputs === "object" ? (row.provided_inputs as Record<string, unknown>) : {};
  // A legacy row derived before the evidence-aware rule can still list a key the
  // scan answers; the detail page resolves that live, so it drops out of
  // "missing" without rewriting the persisted list.
  const satisfied = new Set(ctx.scanSatisfiedInputs ?? []);
  const missing = required.filter((key) => !satisfied.has(key) && (provided[key] === undefined || provided[key] === null || provided[key] === ""));
  const template = findTemplate(row.template_key);
  const blockingInputs = template ? gateBlockingInputs(template, provided, satisfied) : [];
  const factors = Array.isArray(row.priority_factors) ? (row.priority_factors as PriorityFactor[]) : [];
  const evidence = (row.evidence && typeof row.evidence === "object" ? row.evidence : {}) as Partial<ActionOverview["evidence"]>;
  const findingKeys = Array.isArray(row.source_finding_keys) ? row.source_finding_keys.filter((key): key is string => typeof key === "string") : [];
  // Derivation refreshes can attach findings to an owner-objective task while
  // retaining its original source. Finding provenance, not source alone, wins.
  const findingEvidence = row.source === "finding" || (Array.isArray(row.source_finding_keys) && row.source_finding_keys.length > 0)
    ? recordedFindingEvidence(findingKeys) : null;
  const phaseKey = displayPhaseKey({
    capability: row.capability,
    actionState: row.action_state,
    runState: ctx.latestRun?.state ?? null,
    approvalState,
    deliveryState,
    measurementState: row.measurement_state,
    applied: ctx.applied ?? false,
    verified: ctx.verified ?? false,
    exported: Boolean(ctx.latestVersion?.first_exported_at),
    // "Answers saved · ready to draft" only where there is a draft to write;
    // checklist tasks (no agent) keep their own phase.
    hasOwnerAnswers: Boolean(template?.agentKey) && required.some((key) => {
      const value = typeof provided[key] === "string" ? (provided[key] as string).trim() : "";
      if (!value) return false;
      if (key === "approved_claim") return ctx.brandApprovedClaim !== undefined && value !== (ctx.brandApprovedClaim ?? "").trim();
      return isOwnerTypedInput(key);
    }),
  });
  return {
    id: row.id,
    templateKey: row.template_key as TemplateKey,
    capability: row.capability,
    delivery: template?.delivery ?? null,
    location: ctx.location ?? { id: row.location_id, slug: "all", name: ALL_LOCATIONS },
    title: text(row.title, localized(row.template_key, row.template_key)),
    summary: text(row.summary, localized("", "")),
    evidence: {
      factType: (evidence.factType as FactType) ?? "Observed",
      source: evidence.source ?? "",
      value: evidence.value ?? "",
      detail: text(evidence.detail, localized("", "")),
      // Stored scan explanations can contain advice and causal claims. Never
      // promote that prose to an observation when reading legacy finding tasks.
      ...findingEvidence,
      observedAt: evidence.observedAt ?? row.updated_at,
      // The persisted label was frozen at derivation time ("Updated today" days
      // later); recompute it from the observation whenever that is a real date.
      freshness: Number.isFinite(Date.parse(evidence.observedAt ?? ""))
        ? freshnessText(evidence.observedAt as string, ctx.now ?? new Date())
        : text(evidence.freshness, localized("", "")),
      ...(typeof evidence.followUpOfActionId === "string" &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(evidence.followUpOfActionId)
        ? { followUpOfActionId: evidence.followUpOfActionId } : {}),
    },
    priority: row.priority,
    priorityFactors: factors.map((factor) => ({ key: factor.key, label: factorLabel(factor.key), points: factor.points })),
    effortMinutes: row.effort_minutes,
    requiredInputs: required,
    missingInputs: missing,
    blockingInputs,
    evidenceInputs: required.filter((key) => satisfied.has(key)),
    assignee: ctx.assignee ?? undefined,
    dueAt: row.due_at ?? undefined,
    actionState: row.action_state,
    runState,
    approvalState: approvalState ?? "draft",
    deliveryState,
    measurementState: row.measurement_state,
    applied: ctx.applied ?? false,
    appliedOn: ctx.appliedOn ?? null,
    verified: ctx.verified ?? false,
    verifiedOn: ctx.verifiedOn ?? null,
    displayPhase: displayPhaseText(phaseKey),
    displayPhaseKey: phaseKey,
    latestVersion: ctx.latestVersion
      ? {
          id: ctx.latestVersion.id,
          versionNo: ctx.latestVersion.version_no,
          approvalState: ctx.latestVersion.approval_state,
          deliveryState: ctx.latestVersion.delivery_state,
        }
      : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function localeOf(locale: string): PrototypeLocale {
  return locale === "en" || locale === "zh-TW" ? locale : "zh-HK";
}
