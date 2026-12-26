import { buildAeoTrendModel, type AeoTrendModel } from "@/lib/trends/aeo-trend-model";
import { buildTrendModel, type StoredDiff, type TrendModel } from "@/lib/trends/history-model";
import { localized, type ActionState, type FactType, type LocalizedText } from "@/lib/domain";
import { loadAuthorizedEvidence } from "@/lib/evidence/load-authorized";
import type { EvidenceGalleryItem } from "@/lib/report/view-model";
import { sanitizeReportProof } from "@/lib/report/sanitize-proof";
import { inLocationScope, type Membership } from "@/lib/auth";
import { getPool } from "@/lib/db/client";
import { pauseState } from "@/lib/budgets/pause";
import { mailAvailability, parseRecipientAllowlist } from "@/lib/mail/availability";
import { artifactRepository } from "@/lib/repositories/artifacts";
import { assetRepository } from "@/lib/repositories/assets";
import { mailOutboxRepository } from "@/lib/repositories/mail-outbox";
import { brandPrimaryClaim, getBrand, type BrandProfile } from "@/lib/workspace/brand";
import { deriveFaqQuestions, profileFactFor, type FaqQuestion } from "@/lib/workspace/faq-questions";
import { applicationRepository } from "@/lib/repositories/applications";
import { workspaceReadRepository } from "@/lib/repositories/workspace-read";
import { parseInstagramAccountRef } from "@/lib/repositories/instagram-connection";
import { actionListRepository, type ActionListScope } from "@/lib/repositories/action-list";
import { actionListFingerprint, actionPageSize, decodeActionCursor, encodeActionCursor } from "@/lib/workspace/action-list-cursor";
import type { WorkspaceRole } from "@/lib/workspace/authorize-workspace";
import type { GuardrailFlag, VersionOrigin } from "@/lib/workspace/version-meta";
import type { AttributionBasis } from "@/lib/workspace/applications";
import { filterSelectedReviews, scannedReviewKey, selectScannedReviews } from "@/lib/workspace/evidence-inputs";
import { buildActionOverview, type ActionOverview, type ActionRow } from "@/lib/workspace/overview";
import { currentPeriod, type LocationSummary, type WorkspaceContext } from "@/lib/workspace/queries";
import { monthWindow } from "@/lib/workspace/month-window";
import type { HomeCopyFollowUp } from "@/lib/workspace/copy-follow-up";
import { selectHomeReviewFollowUp, type HomeReviewFollowUp } from "@/lib/workspace/home-review-follow-up";
import { actionListFilters, type DueFilter } from "@/lib/workspace/action-list-filters";
import { ownerTypedAnswers, type OwnerAnswerField } from "@/lib/workspace/owner-answers";
import { reapStrandedRuns } from "@/lib/workspace/run-reaper";
import { classifyComparison, rowToSnapshot, type ComparisonState, type ScanDiffRow, type SnapshotRecord } from "@/lib/workspace/snapshots";
import { snapshotComparisonContext, type SnapshotComparisonContext } from "@/lib/repositories/snapshots";
import { TEMPLATES, type TemplateKey } from "@/lib/workspace/templates";
import { comparableSearchMetric, visibleMetrics, type MetricKey } from "@/lib/workspace/metrics";

/**
 * Page read models for the workspace (CLAUDE.md Phase 3 item 3, §3.5.5).
 * Same rules as lib/workspace/queries.ts: the caller has already been
 * authorised; every number is copied from the table that owns it; nothing is
 * aggregated across locations (guardrail 2: "never a fabricated aggregate").
 */
export type LocationScope = string | "all";

export interface HomeChanged {
  factType: FactType;
  delta: number | null;
  base: number | null;
  head: number | null;
  reason: string | null;
  comparable: boolean;
}

export interface HomeProof {
  factType: FactType;
  /** Which signal earned `Attributed`; null when unattributed or predating migration 0006. */
  attributionBasis: AttributionBasis | null;
  metricKey: string;
  before: number | null;
  after: number | null;
  delta: number | null;
  windowDays: number | null;
  observedAt: string;
}

export interface HomeBrief {
  locationSlug: LocationScope;
  location: LocationSummary | null;
  snapshot: SnapshotRecord | null;
  changed: HomeChanged;
  priority: ActionOverview | null;
  /** The opening of the priority's latest version, so Today shows what the owner is about to check. */
  priorityPreview?: string | null;
  openActions: ActionOverview[];
  /** Total in the authorized scope; openActions is only the bounded first page. */
  openActionCount?: number;
  /** Recent applied review reply; completion and its exact saved version stay independent of a new draft. */
  reviewFollowUp?: HomeReviewFollowUp | null;
  /** Only a clipboard-confirmed copy creates this question; it does not mean posted. */
  copyFollowUp?: HomeCopyFollowUp | null;
  proof: HomeProof | null;
  /** `resolved`/`regressed` are null without a comparable diff: unknown, never 0 (guardrail 2). */
  month: { resolved: number | null; regressed: number | null; awaitingApproval: number; completed: number; measured: number };
  /**
   * Day of the month the location's monthly rescan cadence falls on, or null
   * when no cadence is recorded. Deliberately not a date: nothing dispatches a
   * due `scan_schedules` row and `next_run_at` is never advanced, so a date
   * would name a run that is not coming.
   */
  rescanCadenceDay: number | null;
  drafts: number;
  agentStrip: { scout: boolean; priority: boolean; drafts: number; awaiting: number };
  ledger: { resolved: string[]; regressed: string[]; decayed: string[] };
  integrations: IntegrationsModel;
  /** Signed evidence (300 s URLs) for the snapshot's job, newest first, at most HOME_EVIDENCE_LIMIT; empty when none or unavailable. */
  evidence: EvidenceGalleryItem[];
}

export const HOME_EVIDENCE_LIMIT = 6;

/** Best-effort: the Home brief must render even when the evidence bucket is unreachable. */
export async function loadHomeEvidence(jobId: string | null): Promise<EvidenceGalleryItem[]> {
  if (!jobId) return [];
  try {
    const gallery = await loadAuthorizedEvidence(jobId);
    return gallery.items.slice(0, HOME_EVIDENCE_LIMIT);
  } catch (cause) {
    console.error("[workspace/home] evidence unavailable", { category: "home_evidence_failed", message: cause instanceof Error ? cause.message : "unknown" });
    return [];
  }
}

export interface ActionFilters {
  q?: string;
  assignee?: string;
  due?: DueFilter;
  location?: LocationScope;
  view?: "all" | "needs_input" | "drafts" | "awaiting_approval" | "completed";
  channel?: "google" | "instagram" | "website" | "search_ai";
  status?: ActionState;
  cursor?: string;
  pageSize?: number;
}

export interface ActionListResult {
  actions: ActionOverview[];
  counts: Record<NonNullable<ActionFilters["view"]>, number>;
  nextCursor: string | null;
  hasMore: boolean;
}

export interface VersionRow {
  id: string;
  /** Server-resolved campaign provenance for this exact task version, including member edits. */
  campaign?: "pilot" | "inactive" | "restricted";
  action_id: string;
  version_no: number;
  body: string;
  alt_text: string | null;
  author_type: "user" | "agent";
  author_user_id: string | null;
  approval_state: ActionOverview["approvalState"];
  delivery_state: ActionOverview["deliveryState"];
  approved_at: string | null;
  reviewer_comment: string | null;
  created_at: string;
  /**
   * When the version was first exported (pre-0014 column), else null. The
   * export step and button read this, not `delivery_state === "exported"`,
   * because a published version keeps `delivery_state = 'published'` after
   * an export (P4.6).
   */
  first_exported_at: string | null;
  /**
   * Parsed from `output_versions.meta` by the repository (see
   * lib/workspace/version-meta.ts). The raw blob deliberately does not travel:
   * it is unconstrained jsonb, and the approver only needs the classification.
   */
  origin: VersionOrigin;
  managedReviewReply?: true;
  agentKey: string | null;
  checked: boolean;
  guardrails: GuardrailFlag[];
  agentNotes: string[];
  acceptanceCriteria: string[];
  /** The offer revision this version recorded; null for a non-offer action or when none was recorded. */
  offerRevision: number | null;
}

export interface RunRow {
  id: string;
  action_id: string;
  agent_key: string;
  state: ActionOverview["runState"];
  error: string | null;
  created_at: string;
  finished_at: string | null;
  usage_pending?: boolean;
  /** Model follow-up keys from the finished run, kept so a reload can reopen the questions. */
  facts_needed?: string[] | null;
}

export interface MeasurementRow {
  id: string;
  action_id: string;
  metric_key: string;
  before_value: number | string | null;
  after_value: number | string | null;
  delta: number | string | null;
  fact_type: FactType;
  /** Which signal earned `Attributed`; null on rows predating migration 0006. */
  attribution_basis: AttributionBasis | null;
  window_days: number | null;
  created_at: string;
  /** The after-snapshot's location; NULL for a workspace-wide action. */
  location_id: string | null;
  /** The measured action's own location (NULL = all locations). Optional so existing fixtures keep compiling. */
  action_location_id?: string | null;
  /** When the after-scan was observed (Postgres text); null when the snapshot is gone. Optional, as above. */
  after_observed_at?: string | null;
}

/**
 * Evidence the scan already collected for an input the template asks for, so
 * the detail page can show it instead of a blank form. Always `Observed`: these
 * are the exact excerpts the agent will receive, read from the same
 * `audit_jobs.raw_data` through the same selector.
 */
export interface ScanInputEvidence {
  /** Existing sanitized business Maps page, never an exact review URL. */
  mapsUrl?: string | null;
  key: "reviews_without_response";
  source: "gbp_reviews";
  factType: FactType;
  snapshotId: string | null;
  jobId: string;
  observedAt: string;
  /** `key` is the stable handle the owner's selection is stored against (P2.2, "selected-review replies"). */
  reviews: Array<{ key: string; rating: number | null; excerpt: string; time: string | null }>;
  /**
   * The keys the next draft will actually use, resolved through the same
   * `filterSelectedReviews` the run path applies -- so the checkboxes cannot
   * disagree with what the agent receives, including the fallback where a
   * stored selection has gone stale against a newer scan.
   */
  selected: string[];
  /** Unanswered reviews the agent will draft from. */
  available: number;
  /** Reviews the scan RETAINED (capped at 3), not the 5 metrics inspects. */
  inspected: number;
  /** What Google reported in total, when the snapshot measured it. */
  populationCount: number | null;
}

/**
 * P2.3 item 17: a compact "business details used" summary shown before
 * generation, so an owner can see -- and, via a link to Brand settings, fix
 * -- exactly what the next draft will be grounded in, instead of finding out
 * only from the post-generation brand-check-panel badge.
 */
export interface BusinessContextRow {
  key:
    | "workspace"
    | "location"
    | "market"
    | "brand_voice"
    | "approved_claims"
    | "prohibited_terms"
    | "languages"
    | "asset_rights"
    | "snapshot_observed_at";
  label: LocalizedText;
  value: LocalizedText;
  /** Where this row's value comes from, so a stale or wrong value points the owner at the right place to fix it. */
  origin: LocalizedText;
}

export type BusinessContextSummary = BusinessContextRow[];

/**
 * P2.3 item 11: the FAQ + JSON-LD template's three owner_fact_* inputs used
 * to render as unlabelled blank boxes. Empty for every other template.
 */
export interface FaqQuestionField {
  key: "owner_fact_1" | "owner_fact_2" | "owner_fact_3";
  question: LocalizedText;
  /** From brand_profiles.facts, when the brand already has an answer -- so the owner is not asked to retype it. */
  prefill: string | null;
  /** The shop-profile key this question maps to (opening_hours, phone, ...), or null for a search-derived question. */
  brandFactKey: string | null;
  /** What the owner already saved on this task (actions.provided_inputs), shown back to them (QA F-09). */
  saved: string | null;
}

export interface ActionDetail {
  action: ActionOverview;
  /** The `actions.offer_id` column: set only for an offer promotion action (P4.1). */
  offerId: string | null;
  versions: VersionRow[];
  runs: RunRow[];
  measurements: MeasurementRow[];
  scanInputs: ScanInputEvidence[];
  businessContext: BusinessContextSummary;
  faqQuestions: FaqQuestionField[];
  /**
   * Whether the shop profile has been saved once (so a facts-only save will not
   * pick a voice for the owner), and its confirmed facts (QA F-04).
   */
  profile?: { ready: boolean; facts: Record<string, string> };
  /**
   * Answers the owner typed on this task other than the scan FAQ questions
   * (approved claim, booking link, FAQ answers without scan questions, ...),
   * shown back under "Your answers" (QA F-09 re-test, 2026-12-12).
   */
  ownerAnswers?: OwnerAnswerField[];
}

export interface InsightsSeriesPoint {
  snapshotId: string;
  observedAt: string;
  score: number | null;
  coverage: number;
  comparable: boolean;
  incomparableReason: string | null;
}

export interface MetricCard {
  metricKey: MetricKey;
  denominator?: number;
  before: number | null;
  after: number | null;
  delta: number | null;
  factType: FactType;
  observedAt: string;
}

/**
 * P2.1 item 7: the approved/exported work itself, not only the scores and
 * checks it produced. `counted` deliveries only -- exactly the ones guardrail
 * 7 ("approved deliveries, not tokens") treats as real, so a repeat copy of
 * an already-exported version never shows twice.
 */
export interface DeliveredWorkRow {
  action_id: string;
  template_key: TemplateKey;
  title: LocalizedText;
  version_id: string;
  version_no: number;
  mode: "export" | "copy" | "publish";
  channel: string | null;
  delivered_at: string;
}

export interface InsightsLocationSummary {
  location: LocationSummary;
  score: number | null;
  coverage: number | null;
  comparable: boolean | null;
  observedAt: string | null;
  comparisonState?: ComparisonState | null;
}

export interface InsightsModel {
  locationSlug: LocationScope;
  location: LocationSummary | null;
  series: InsightsSeriesPoint[];
  trend: TrendModel;
  aeoTrend: AeoTrendModel;
  metricCards: MetricCard[];
  /** True only when the head scan has a comparable diff; the ledger is empty otherwise. */
  ledgerComparable: boolean;
  ledger: { resolved: string[]; regressed: string[]; decayed: string[] };
  perLocation: InsightsLocationSummary[];
  deliveries: DeliveredWorkRow[];
  /** What the latest scan measured per source, for "what we couldn't check" (QA F-06); null without a scan. */
  headModuleStates?: SnapshotRecord["moduleStates"] | null;
  /**
   * Modules measured in both scans of the head's comparable diff (scan_diffs.intersection_modules,
   * engine spelling `gbp | ig | aeo`); empty when not comparable. A metric delta is honest only
   * for these (§3.5.3).
   */
  headIntersectionModules?: string[];
  /** Verified comparison state for the latest snapshot; null when there is no scoped location or scan. */
  comparisonState?: ComparisonState | null;
  comparisonHeadJobId?: string;
}

export interface AuditEventRow {
  id: number;
  workspace_id: string | null;
  location_id: string | null;
  actor_type: "user" | "agent" | "system" | "scanner";
  actor_id: string | null;
  event: string;
  entity_type: string | null;
  entity_id: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
}

export interface IntegrationsModel {
  google: { status: "active" | "expired" | "revoked" | "error" | "not_connected"; expiresAt: string | null; updatedAt: string | null };
  instagram: {
    handle: string | null;
    state: SnapshotRecord["moduleStates"]["instagram"]["status"] | "unknown";
    limitationCode: string | null;
    /**
     * The Meta Graph connection (P20.1). Separate from the public handle above:
     * the handle powers scan-time public evidence, while this connection is the
     * owner-authorised professional account reserved for later explicit
     * publishing and insights. `not_connected` covers "never connected".
     */
    connection: {
      status: "active" | "expired" | "revoked" | "error" | "not_connected";
      accountRef: { id: string; username: string } | null;
      updatedAt: string | null;
    };
  };
  website: { state: SnapshotRecord["moduleStates"]["website"]["status"] | "unknown"; checksPassed: number | null; checksEvaluated: number | null; observedAt: string | null };
}

export interface CalendarModel {
  nextScans: Array<{ locationId: string | null; locationName: string | null; locationSlug?:string; placeId: string; anniversaryDay: number | null; cadence: string; nextDueAt?: string | null }>;
  dueActions: ActionOverview[];
}

export interface NotificationRow {
  id: string;
  kind: string;
  title: LocalizedText;
  body: LocalizedText | null;
  href: string | null;
  read_at: string | null;
  created_at: string;
}

export interface NotificationsModel {
  inApp: NotificationRow[];
  /** The workspace's "allow these emails" gates -- owner-only to change (global-constraints.md departure 2). */
  email: { rescanComplete: boolean; regressionAlert: boolean; monthlyDigest: boolean };
  /** The caller's own role, so the view can disable the owner-only card without a second round trip. */
  role: WorkspaceRole;
  /**
   * The caller's one effective mail state (memberMailState) -- the only
   * thing the settings note is rendered from. Only "open" may say "we'll
   * email you".
   */
  mailState: MemberMailState;
  /** The caller's own two mail opt-ins (`workspace_members.mail_*`), always editable regardless of role. */
  myEmails: { rescanComplete: boolean; regressionAlert: boolean };
  /** The address mail would go to (the caller's own account email); null only if the session has none. */
  myAddress: string | null;
}

/**
 * Whether the signed-in member would actually get event mail, as one value
 * (final-review fix 2). Checked in this order, first match wins:
 * - `closed`: mail itself is not open (mailAvailability).
 * - `paused`: the MAIL_PAUSED incident switch is on.
 * - `no_address`: no app_users.email to send to.
 * - `not_allowlisted`: MAIL_RECIPIENT_ALLOWLIST is set and excludes the
 *   address (same trimmed, lower-cased compare as decideRecipient).
 * - `none_on`: the member has neither of their own switches on.
 * - `blocked`: every kind the member switched on is disallowed by the
 *   workspace gate.
 * - `open`: at least one kind is both allowed and switched on.
 */
export type MemberMailState = "closed" | "paused" | "no_address" | "not_allowlisted" | "none_on" | "blocked" | "open";

function memberMailState(input: {
  open: boolean;
  paused: boolean;
  address: string | null;
  allowlist: Set<string> | null;
  gates: { rescanComplete: boolean; regressionAlert: boolean };
  mine: { rescanComplete: boolean; regressionAlert: boolean };
}): MemberMailState {
  if (!input.open) return "closed";
  if (input.paused) return "paused";
  if (!input.address) return "no_address";
  if (input.allowlist && !input.allowlist.has(input.address.trim().toLowerCase())) return "not_allowlisted";
  if (!input.mine.rescanComplete && !input.mine.regressionAlert) return "none_on";
  const deliverable = (input.mine.rescanComplete && input.gates.rescanComplete) || (input.mine.regressionAlert && input.gates.regressionAlert);
  return deliverable ? "open" : "blocked";
}

/**
 * The recurring day of the month a monthly cadence falls on. `anniversary_day`
 * is `smallint NOT NULL` constrained to 1..28, so it is authoritative; the
 * `next_run_at` fallback covers a row written by something other than this app.
 * A paused cadence has no day to show.
 */
function cadenceDay(schedule: { cadence: string; anniversary_day: number | null; next_run_at: string | null } | null): number | null {
  if (!schedule || schedule.cadence !== "monthly") return null;
  if (schedule.anniversary_day && schedule.anniversary_day >= 1 && schedule.anniversary_day <= 28) return schedule.anniversary_day;
  const parsed = schedule.next_run_at ? new Date(schedule.next_run_at) : null;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed.getUTCDate() : null;
}

const TEMPLATE_CHANNEL = new Map<string, ActionFilters["channel"]>(TEMPLATES.map((t) => [t.key, t.channel]));
const TEMPLATE_REQUIRES_ASSET = new Set<string>(TEMPLATES.filter((t) => t.requiredInputs.includes("asset_or_text_only")).map((t) => t.key));
const NONE_SAVED = localized("None saved", "尚未儲存", "尚未儲存");
const FROM_BRAND_SETTINGS = localized("From Brand settings", "來自品牌設定", "來自品牌設定");
const FROM_WORKSPACE_RECORD = localized("From the workspace record", "來自工作台記錄", "來自工作台紀錄");
const FROM_LATEST_SCAN = localized("From the latest scan", "來自最新掃描", "來自最新掃描");
const FROM_ASSETS = localized("From photos and menus", "來自相片同餐牌", "來自照片與菜單");
const ASSET_RIGHTS_LABEL: Record<string, LocalizedText> = {
  approved: localized("Approved", "已確認", "已確認"),
  needs_review: localized("Needs review", "需要審閱", "需要審閱"),
  rejected: localized("Rejected", "已拒絕", "已拒絕"),
};

/** P2.3 item 17. Reads the same brand profile and asset the agent prompt itself will use, so this can never show a different value than what generation actually grounds on. */
async function buildBusinessContext(ctx: WorkspaceContext, row: ActionRow, action: ActionOverview, brand: BrandProfile): Promise<BusinessContextSummary> {
  const location = ctx.locations.find((l) => l.id === row.location_id) ?? null;
  const marketLabel = ctx.workspace.market === "tw" ? localized("Taiwan (TWD)", "台灣（新台幣）", "台灣（新台幣）") : localized("Hong Kong (HKD)", "香港（港元）", "香港（港元）");
  const rows: BusinessContextRow[] = [
    { key: "workspace", label: localized("Workspace", "工作台", "工作台"), value: localized(ctx.workspace.name, ctx.workspace.name), origin: FROM_WORKSPACE_RECORD },
    {
      key: "location",
      label: localized("Location", "地點", "據點"),
      value: location ? localized(location.name, location.name) : localized("All locations", "所有地點", "所有據點"),
      origin: FROM_WORKSPACE_RECORD,
    },
    { key: "market", label: localized("Market", "市場", "市場"), value: marketLabel, origin: FROM_WORKSPACE_RECORD },
    { key: "brand_voice", label: localized("Brand voice", "品牌語氣", "品牌語氣"), value: localized(brand.voice, brand.voice), origin: FROM_BRAND_SETTINGS },
    {
      key: "approved_claims",
      label: localized("Approved claims", "已確認聲稱", "已確認聲明"),
      value: brand.approvedClaims.length ? localized(brand.approvedClaims.join(" · "), brand.approvedClaims.join(" · ")) : NONE_SAVED,
      origin: FROM_BRAND_SETTINGS,
    },
    {
      key: "prohibited_terms",
      label: localized("Prohibited terms", "禁用字詞", "禁用字詞"),
      value: brand.prohibitedTerms.length ? localized(brand.prohibitedTerms.join(" · "), brand.prohibitedTerms.join(" · ")) : NONE_SAVED,
      origin: FROM_BRAND_SETTINGS,
    },
    {
      key: "languages",
      label: localized("Languages", "語言", "語言"),
      value: brand.languages.length ? localized(brand.languages.join(", "), brand.languages.join(", ")) : NONE_SAVED,
      origin: FROM_BRAND_SETTINGS,
    },
    {
      key: "snapshot_observed_at",
      label: localized("Evidence observed", "證據觀察時間", "證據觀察時間"),
      value: localized(action.evidence.observedAt, action.evidence.observedAt),
      origin: FROM_LATEST_SCAN,
    },
  ];
  if (TEMPLATE_REQUIRES_ASSET.has(row.template_key)) {
    const provided = row.provided_inputs && typeof row.provided_inputs === "object" ? (row.provided_inputs as Record<string, unknown>) : {};
    if (provided.text_only === true) {
      rows.push({
        key: "asset_rights",
        label: localized("Photo", "相片", "照片"),
        value: localized("Text-only post; no asset attached", "純文字帖文，冇附相", "純文字貼文，未附照片"),
        origin: FROM_ASSETS,
      });
    } else {
      const assetId = typeof provided.asset_id === "string" ? provided.asset_id : null;
      const asset = assetId ? await assetRepository().get(ctx.workspace.id, assetId) : null;
      rows.push({
        key: "asset_rights",
        label: localized("Photo rights", "相片版權", "照片版權"),
        value: asset
          ? { en: `${asset.filename} · ${ASSET_RIGHTS_LABEL[asset.rights_status]?.en ?? asset.rights_status}`, "zh-HK": `${asset.filename} · ${ASSET_RIGHTS_LABEL[asset.rights_status]?.["zh-HK"] ?? asset.rights_status}`, "zh-TW": `${asset.filename} · ${ASSET_RIGHTS_LABEL[asset.rights_status]?.["zh-TW"] ?? asset.rights_status}` }
          : localized("No asset selected yet", "未揀相", "尚未選擇照片"),
        origin: FROM_ASSETS,
      });
    }
  }
  return rows;
}

/**
 * P2.3 item 11. Derives the same three questions runAgentForAction derives
 * for the prompt (lib/workspace/runs.ts), reading the referenced snapshot's
 * website checks and un-cited AEO queries through the same artifactRepository
 * methods, so the detail page's labels and prefills can never disagree with
 * what generation actually grounds on.
 */
async function deriveActionFaqQuestions(workspaceId: string, row: Pick<ActionRow, "template_key" | "source_snapshot_id">): Promise<FaqQuestion[]> {
  if (row.template_key !== "visibility-content" || !row.source_snapshot_id) return [];
  const artifacts = artifactRepository();
  const snapshot = await artifacts.assistantSnapshot(workspaceId, row.source_snapshot_id);
  if (!snapshot) return [];
  const aeoQueries = await artifacts.assistantAeoQueries(workspaceId, snapshot.jobId);
  return deriveFaqQuestions({
    failingWebsiteChecks: (snapshot.websiteChecks?.results ?? []).filter((r) => !r.pass).map((r) => r.key),
    aeoQueries,
  });
}

/**
 * The owner-facing questions behind each listed action's `owner_fact_*`
 * inputs, keyed by action id. Same derivation as the action page, so Ask
 * Kinnso asks the questions the owner will see there, not internal keys.
 */
export async function loadActionInputQuestions(workspaceId: string, actionIds: readonly string[]): Promise<Map<string, Array<FaqQuestion & { saved: string | null }>>> {
  const result = new Map<string, Array<FaqQuestion & { saved: string | null }>>();
  if (!actionIds.length) return result;
  const rows = await workspaceReadRepository().actions(workspaceId, { ids: [...actionIds] });
  await Promise.all(rows.map(async (row) => {
    const questions = await deriveActionFaqQuestions(workspaceId, row);
    const provided = row.provided_inputs && typeof row.provided_inputs === "object" ? (row.provided_inputs as Record<string, unknown>) : {};
    // QA F-04: the owner's saved answers travel with the questions, so Ask
    // Kinnso does not ask for something already answered on the task.
    if (questions.length) result.set(row.id, questions.map((q) => {
      const saved = provided[q.key];
      return { ...q, saved: typeof saved === "string" && saved.trim() ? saved.trim() : null };
    }));
  }));
  return result;
}

async function buildFaqQuestions(ctx: WorkspaceContext, row: ActionRow, brand: BrandProfile): Promise<FaqQuestionField[]> {
  const questions = await deriveActionFaqQuestions(ctx.workspace.id, row);
  const provided = row.provided_inputs && typeof row.provided_inputs === "object" ? (row.provided_inputs as Record<string, unknown>) : {};
  return questions.map((q) => {
    const saved = provided[q.key];
    return {
      key: q.key,
      question: q.question,
      prefill: profileFactFor(brand.facts, q),
      brandFactKey: q.brandFactKey,
      saved: typeof saved === "string" && saved.trim() ? saved.trim() : null,
    };
  });
}

const OPEN_STATES: ActionState[] = ["recommended", "needs_input", "ready", "in_progress"];
const METRIC_CARD_KEYS: MetricKey[] = ["gbp.response_rate_pct", "gbp.rating", "ig.days_since_last_post",
  "aeo.v2.ai_mentions", "aeo.v2.ai_cited_answers", "aeo.v2.maps_rank", "aeo.v2.organic_rank", "website.checks_passed"];

function num(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function resolveLocation(ctx: WorkspaceContext, scope: LocationScope): LocationSummary | null {
  if (scope === "all") return null;
  return ctx.locations.find((l) => l.slug === scope) ?? ctx.locations.find((l) => l.isPrimary) ?? ctx.locations[0] ?? null;
}

function locationText(location: LocationSummary | null): { id: string | null; slug: string; name: LocalizedText } {
  if (!location) return { id: null, slug: "all", name: localized("All locations", "所有地點") };
  return { id: location.id, slug: location.slug, name: localized(location.name, location.name) };
}

// ---------------------------------------------------------------------------
// Loaders (service role; rows only)
// ---------------------------------------------------------------------------

async function read<T>(label: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    // F-16: the SQLSTATE only -- never the message or the SQL, which can carry
    // data. Without it, a production "actions lookup failed" could not tell a
    // missing column (42703) from a privilege (42501) or a timeout (57014).
    const code = (error as { code?: unknown } | null)?.code;
    console.error("[workspace] read failed", { category: "workspace_read_failed", read: label, code: typeof code === "string" ? code : undefined });
    throw new Error(`${label} lookup failed`);
  }
}

export async function loadSnapshotsForLocation(workspaceId: string, locationId: string, limit = 12): Promise<SnapshotRecord[]> {
  const rows = await read("snapshots", () => workspaceReadRepository().snapshots(workspaceId, locationId, limit));
  return rows.map(rowToSnapshot);
}

export async function loadDiffById(diffId: string | null, workspaceId: string, headJobId: string | null): Promise<ScanDiffRow | null> {
  if (!diffId || !headJobId) return null;
  return read("diff", () => workspaceReadRepository().diff(diffId, workspaceId, headJobId));
}

export async function loadActionRows(workspaceId: string, opts: { locationId?: string | null; states?: ActionState[]; ids?: string[] } = {}): Promise<ActionRow[]> {
  return read("actions", () => workspaceReadRepository().actions(workspaceId, opts));
}

/**
 * The profile claim to compare a saved approved_claim against, read only when
 * a row actually holds one (so most list loads skip the query). undefined
 * means not looked up; the overview then never counts the claim.
 */
async function brandClaimForRows(workspaceId: string, rows: readonly ActionRow[]): Promise<string | null | undefined> {
  const holdsClaim = rows.some((row) => {
    const provided = row.provided_inputs && typeof row.provided_inputs === "object" ? (row.provided_inputs as Record<string, unknown>) : {};
    return typeof provided.approved_claim === "string" && provided.approved_claim.trim() !== "";
  });
  if (!holdsClaim) return undefined;
  // Only a card label depends on this: a failed read leaves the claim
  // uncounted (the previous behaviour) rather than failing the task list.
  try { return await brandPrimaryClaim(workspaceId); } catch { return undefined; }
}

export async function overviewsFor(ctx: WorkspaceContext, rows: ActionRow[], scanSatisfiedInputs?: readonly string[]): Promise<ActionOverview[]> {
  if (!rows.length) return [];
  const ids = rows.map(row => row.id);
  const repository = workspaceReadRepository();
  const [runs, versions, applications, brandApprovedClaim] = await Promise.all([
    read("runs", () => repository.runs(ctx.workspace.id, ids)),
    read("versions", () => repository.versions(ctx.workspace.id, ids)),
    read("applications", () => applicationRepository().forActions(ctx.workspace.id, ids)),
    brandClaimForRows(ctx.workspace.id, rows),
  ]);
  const latestRun = new Map<string, RunRow>();
  for (const run of runs) if (!latestRun.has(run.action_id)) latestRun.set(run.action_id, run);
  const latestVersion = new Map<string, VersionRow>();
  for (const version of versions) if (!latestVersion.has(version.action_id)) latestVersion.set(version.action_id, version);
  const appliedAt = new Map<string, string>();
  for (const row of applications) {
    // owner_asserted only: `applied`/`appliedOn` drive the owner-facing "you
    // marked this applied on {date}" line, so a verifier's row must never be
    // rendered as something the owner said. strongestBasis keeps the same
    // distinction for attribution.
    if (row.source !== "owner_asserted") continue;
    // forActions returns newest-first and excludes retracted rows, so the first
    // row seen for an action is the one to show.
    if (!appliedAt.has(row.action_id)) appliedAt.set(row.action_id, row.asserted_at);
  }
  // A separate map from the SAME rows for the independent verifier source.
  // Kept apart from appliedAt above -- an owner assertion must never populate
  // `verified`, and a verifier row must never populate `applied`.
  const verifiedAt = new Map<string, string>();
  for (const row of applications) {
    if (row.source !== "verified") continue;
    if (!verifiedAt.has(row.action_id)) verifiedAt.set(row.action_id, row.asserted_at);
  }
  const byLocation = new Map(ctx.locations.map(location => [location.id, location]));
  return rows.map(row => buildActionOverview(row, {
    location: row.location_id ? locationText(byLocation.get(row.location_id) ?? null) : null,
    latestRun: latestRun.get(row.id) ?? null,
    latestVersion: latestVersion.get(row.id) ?? null,
    applied: appliedAt.has(row.id),
    appliedOn: appliedAt.get(row.id) ?? null,
    verified: verifiedAt.has(row.id),
    verifiedOn: verifiedAt.get(row.id) ?? null,
    scanSatisfiedInputs,
    brandApprovedClaim,
  }));
}

function changedFrom(snapshot: SnapshotRecord | null, diff: ScanDiffRow | null): HomeChanged {
  if (!snapshot || !diff) return { factType: "Unknown", delta: null, base: null, head: snapshot?.overallScore ?? null, reason: diff ? null : "NO_DIFF", comparable: false };
  if (!diff.comparable) return { factType: "Unknown", delta: null, base: num(diff.composite_base), head: num(diff.composite_head), reason: diff.incomparable_reason, comparable: false };
  if (diff.composite_withheld_reason) return { factType: "Unknown", delta: null, base: num(diff.composite_base), head: num(diff.composite_head), reason: diff.composite_withheld_reason, comparable: true };
  return { factType: "Observed", delta: num(diff.composite_delta), base: num(diff.composite_base), head: num(diff.composite_head), reason: null, comparable: true };
}

function toStoredDiff(diff: ScanDiffRow | null): StoredDiff | null {
  if (!diff) return null;
  return {
    comparable: diff.comparable,
    incomparable_reason: diff.incomparable_reason,
    composite_withheld_reason: diff.composite_withheld_reason,
    composite_base: num(diff.composite_base),
    composite_head: num(diff.composite_head),
    composite_delta: num(diff.composite_delta),
    resolved_findings: diff.resolved_findings,
    regressed_findings: diff.regressed_findings,
    decayed_findings: diff.decayed_findings,
    lost_coverage: diff.lost_coverage,
    gained_coverage: diff.gained_coverage,
    created_at: diff.created_at,
  };
}

// ---------------------------------------------------------------------------
// Integrations (also embedded in the home brief)
// ---------------------------------------------------------------------------

/**
 * Whether the Google Business Profile connection is active now. Results uses
 * it to stop asking a connected shop to connect again. A failed read answers
 * false, which keeps the old "Connect Google" wording rather than failing the page.
 */
export async function googleConnectedNow(ctx: WorkspaceContext): Promise<boolean> {
  try { return (await workspaceReadRepository().latestConnection(ctx.workspace.id))?.status === "active"; } catch { return false; }
}

export async function getIntegrations(ctx: WorkspaceContext, latest?: SnapshotRecord | null): Promise<IntegrationsModel> {
  const row = await read("connections", () => workspaceReadRepository().latestConnection(ctx.workspace.id));
  // Separate read: the Meta Graph connection is an owner-authorised account
  // credential, not scan evidence, and must not disappear when a scan snapshot
  // is missing.
  const instagramRow = await read("instagram_connection", () => workspaceReadRepository().latestInstagramConnection(ctx.workspace.id));
  let snapshot = latest ?? null;
  if (snapshot === undefined || snapshot === null) {
    const primary = ctx.locations.find((l) => l.isPrimary) ?? ctx.locations[0];
    snapshot = primary ? (await loadSnapshotsForLocation(ctx.workspace.id, primary.id, 1))[0] ?? null : null;
  }
  return {
    google: { status: row?.status ?? "not_connected", expiresAt: row?.expires_at ?? null, updatedAt: row?.updated_at ?? row?.created_at ?? null },
    instagram: {
      handle: ctx.workspace.instagramHandle,
      state: snapshot?.moduleStates.instagram.status ?? "unknown",
      limitationCode: snapshot?.moduleStates.instagram.limitationCode ?? null,
      connection: {
        status: instagramRow?.status ?? "not_connected",
        accountRef: parseInstagramAccountRef(instagramRow?.account_ref ?? null),
        updatedAt: instagramRow?.updated_at ?? null,
      },
    },
    website: {
      state: snapshot?.moduleStates.website.status ?? "unknown",
      checksPassed: snapshot?.websiteChecks?.passed ?? null,
      checksEvaluated: snapshot?.websiteChecks?.evaluated ?? null,
      observedAt: snapshot?.observedAt ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// Home brief (§3.5.5)
// ---------------------------------------------------------------------------

/** First ~140 characters of a draft, whitespace collapsed; null when there is no text. */
export function previewText(body: string | null): string | null {
  const text = body?.replace(/\s+/g, " ").trim() ?? "";
  if (!text) return null;
  const chars = Array.from(text);
  return chars.length > 140 ? `${chars.slice(0, 140).join("").trimEnd()}…` : text;
}

export async function getHomeBrief(ctx: WorkspaceContext, scope: LocationScope): Promise<HomeBrief> {
  const repository = workspaceReadRepository();
  const location = resolveLocation(ctx, scope);
  const workspaceId = ctx.workspace.id;

  // "all" never aggregates: no snapshot, no score, actions across locations.
  const snapshots = location ? await loadSnapshotsForLocation(workspaceId, location.id, 2) : [];
  const snapshot = snapshots[0] ?? null;
  const diff = await loadDiffById(snapshot?.diffId ?? null, workspaceId, snapshot?.jobId ?? null);
  const changed = changedFrom(snapshot, diff);

  const openList = await listActions(ctx, { location: location?.slug ?? "all" });
  const openActions = openList.actions;
  const priority = openActions[0] ?? null;

  const period = currentPeriod(ctx.workspace.timezone);
  const window = monthWindow(period, ctx.workspace.timezone);
  const allowedLocationIds = ctx.membership.role === "manager" ? ctx.membership.locationScope : null;
  const [measurements, completed, schedules, reviewCandidates, copyFollowUp] = await read("home", () => Promise.all([
    // Scoped to the same location as the rest of the brief. These three were
    // workspace-wide while the snapshot, diff, open actions and schedule beside
    // them were location-scoped, so under a location the proof card could show
    // another shop's outcome and the month counters counted every location.
    // Under ?location=all `location` is null and every predicate short-circuits,
    // preserving today's behaviour by construction.
    repository.measurements(workspaceId, undefined, 1, location?.id ?? null),
    repository.completedActions(workspaceId, window, location?.id ?? null),
    location?.placeId ? repository.schedules(workspaceId, [location.id], ctx.membership.userId) : Promise.resolve([]),
    repository.homeReviewCandidates(workspaceId, location?.id ?? null, allowedLocationIds),
    repository.homeCopyFollowUp(workspaceId, location?.id ?? null, allowedLocationIds, ctx.membership.userId),
  ]));
  const proofRow = measurements[0] ?? null;
  const awaitingApproval = openList.counts.awaiting_approval;
  const priorityPreview = priority?.latestVersion
    ? previewText((await read("home", () => repository.versions(workspaceId, [priority.id])))
      .find((version) => version.id === priority.latestVersion?.id)?.body ?? null)
    : null;
  const [integrations, evidence] = await Promise.all([getIntegrations(ctx, snapshot), loadHomeEvidence(snapshot?.jobId ?? null)]);

  return {
    locationSlug: location ? location.slug : "all",
    location,
    snapshot: snapshot ? { ...snapshot, metrics: visibleMetrics(snapshot.metrics) } : null,
    changed,
    priority,
    priorityPreview,
    copyFollowUp: copyFollowUp ? { ...copyFollowUp, canRecord: ctx.membership.role !== "viewer" && (ctx.membership.role !== "manager" || allowedLocationIds === null || copyFollowUp.locationId !== null && allowedLocationIds.includes(copyFollowUp.locationId)) } : null,
    reviewFollowUp: selectHomeReviewFollowUp(reviewCandidates, {
      workspaceId, locationId: location?.id ?? null, allowedLocationIds, role: ctx.membership.role,
    }),
    openActions,
    openActionCount: openList.counts.all,
    proof: proofRow
      ? {
          factType: proofRow.fact_type,
          attributionBasis: proofRow.attribution_basis,
          metricKey: proofRow.metric_key,
          before: num(proofRow.before_value),
          after: num(proofRow.after_value),
          delta: num(proofRow.delta),
          windowDays: proofRow.window_days,
          observedAt: proofRow.created_at,
        }
      : null,
    month: {
      resolved: diff?.comparable ? diff.resolved_findings.length : null,
      regressed: diff?.comparable ? diff.regressed_findings.length : null,
      awaitingApproval,
      completed: completed.length,
      measured: completed.filter((row) => row.measurement_state === "measured").length,
    },
    rescanCadenceDay: cadenceDay(schedules[0] ?? null),
    drafts: awaitingApproval,
    agentStrip: { scout: Boolean(snapshot), priority: openActions.length > 0, drafts: openList.counts.drafts, awaiting: awaitingApproval },
    // Change only across a comparable pair (guardrail 3); the UI labels these "latest comparable scan".
    ledger: diff?.comparable ? { resolved: diff.resolved_findings, regressed: diff.regressed_findings, decayed: diff.decayed_findings } : { resolved: [], regressed: [], decayed: [] },
    integrations,
    evidence: snapshot?.moduleStates.instagram.limitationCode === "IG_EVIDENCE_INCOMPLETE"
      ? evidence.filter(item => item.provider !== "instagram") : evidence,
  };
}

// ---------------------------------------------------------------------------
// Actions list + detail
// ---------------------------------------------------------------------------

export async function listActions(ctx: WorkspaceContext, filters: ActionFilters): Promise<ActionListResult> {
  const location = resolveLocation(ctx, filters.location ?? "all");
  const scope: ActionListScope = {
    ...actionListFilters(filters, ctx.workspace.timezone),
    workspaceId: ctx.workspace.id, locationId: location?.id ?? null,
    allowedLocationIds: ctx.membership.role === "manager" ? ctx.membership.locationScope : null,
    channelTemplates: filters.channel ? TEMPLATES.filter(t => t.channel === filters.channel).map(t => t.key) : null,
    status: filters.status ?? null,
  };
  const view = filters.view ?? "all";
  const pageSize = actionPageSize(filters.pageSize);
  const fingerprint = actionListFingerprint({ scope: { ...scope, now: undefined }, view, userId: ctx.membership.userId, role: ctx.membership.role });
  const cursor = decodeActionCursor(filters.cursor, fingerprint);
  const repository = actionListRepository();
  const [rows, counts] = await read("action list", () => Promise.all([repository.page(scope, view, pageSize, cursor), repository.counts(scope)]));
  const hasMore = rows.length > pageSize;
  const page = rows.slice(0, pageSize); // SQL already bounded to at most pageSize+1 metadata projections.
  const last = page.at(-1);
  const byLocation = new Map(ctx.locations.map(l => [l.id, l]));
  const brandApprovedClaim = await brandClaimForRows(ctx.workspace.id, page);
  const actions = page.map(row => buildActionOverview(row, {
    location: row.location_id ? locationText(byLocation.get(row.location_id) ?? null) : null,
    assignee: row.assignee_user_id ? { id: row.assignee_user_id, name: row.assignee_name ?? "" } : null,
    latestRun: row.run_state ? { state: row.run_state } : null, latestVersion: row.version,
    applied: Boolean(row.applied_on), appliedOn: row.applied_on,
    verified: Boolean(row.verified_on), verifiedOn: row.verified_on,
    brandApprovedClaim,
  }));
  return { actions, counts, hasMore, nextCursor: hasMore && last ? encodeActionCursor({ score: Number(last.priority_score), updatedAt: last.updated_at, id: last.id }, fingerprint) : null };
}

/** One scoped representative per template, independent of ordinary list pagination. */
export async function listCreateRecommendationSummaries(ctx:WorkspaceContext,locationSlug:LocationScope):Promise<ActionOverview[]> {
  const location=resolveLocation(ctx,locationSlug);
  const rows=await read('create recommendations',()=>actionListRepository().listCreateRecommendationSummaries({workspaceId:ctx.workspace.id,
    locationId:location?.id ?? null,allowedLocationIds:ctx.membership.locationScope,channelTemplates:null,status:null}));
  const locations=new Map(ctx.locations.map(l=>[l.id,l]));
  return rows.map(row=>buildActionOverview(row,{location:row.location_id?locationText(locations.get(row.location_id)??null):null,
    latestRun:row.run_state?{state:row.run_state}:null,latestVersion:row.version}));
}

/** Non-throwing template lookup: an unknown persisted key must not 500 the page. */
const TEMPLATE_AGENT = new Map<string, string | null>(TEMPLATES.map((t) => [t.key, t.agentKey ?? null]));

/**
 * The reviews the draft will actually use, resolved live from stored evidence.
 *
 * Mirrors resolveActionRunContext (lib/workspace/runs.ts) exactly, including its
 * scope refusals: the same snapshot, the same workspace/location checks and the
 * same membership check. Without them a workspace-wide action pinned to another
 * location's snapshot would render that location's raw review text to an
 * out-of-scope manager -- precisely what the run path refuses.
 */
export async function loadScanInputEvidence(
  membership: Membership,
  workspaceId: string,
  row: ActionRow,
): Promise<ScanInputEvidence[]> {
  if (TEMPLATE_AGENT.get(row.template_key) !== "review_reply") return [];
  const db = artifactRepository();
  const snapshot = row.source_snapshot_id
    ? await db.assistantSnapshot(workspaceId, row.source_snapshot_id)
    : await db.assistantLatestSnapshot(workspaceId, row.location_id);
  if (!snapshot) return [];
  if (snapshot.workspaceId !== workspaceId) return [];
  if (row.location_id && snapshot.locationId !== row.location_id) return [];
  if (!inLocationScope(membership, snapshot.locationId)) return [];
  const rawReviewData = await db.assistantReviewData(workspaceId, snapshot.jobId);
  const selection = selectScannedReviews(rawReviewData);
  if (!selection.sampled.length) return [];
  return [{
    key: "reviews_without_response",
    mapsUrl: sanitizeReportProof(rawReviewData, []).gbp?.mapsUrl ?? null,
    source: "gbp_reviews",
    factType: "Observed",
    snapshotId: snapshot.id,
    jobId: snapshot.jobId,
    observedAt: snapshot.observedAt,
    reviews: selection.sampled.map((review) => ({ key: scannedReviewKey(review), rating: review.rating, excerpt: review.text, time: review.time })),
    selected: filterSelectedReviews(
      selection.sampled,
      (row.provided_inputs && typeof row.provided_inputs === "object" ? (row.provided_inputs as Record<string, unknown>) : {}).selected_reviews,
    ).map(scannedReviewKey),
    available: selection.sampled.length,
    inspected: selection.inspected,
    populationCount: snapshot.metrics["gbp.reviews_count"] ?? null,
  }];
}

export async function getAction(ctx: WorkspaceContext, actionId: string): Promise<ActionDetail | null> {
  const rows = await loadActionRows(ctx.workspace.id, { ids: [actionId] });
  const row = rows[0];
  if (!row || row.workspace_id !== ctx.workspace.id) return null;
  // Reconcile runs stranded by a killed handler before anything reads them, so
  // the detail page never renders a permanently 'running' run and the Generate
  // button is never disabled forever. Ordering is load-bearing: overviewsFor
  // derives runState/displayPhaseKey from repository.runs, and the explicit
  // repository.runs call below must see the post-reap row. Both callers of
  // getAction are already authorized (loadOwnerPage -> requireMembership, and
  // authorizeActionMutation), and no minRole gate is added here: a viewer must
  // still be able to trigger reconciliation, which grants nobody anything.
  // See lib/workspace/run-reaper.ts.
  await reapStrandedRuns(ctx.workspace.id, [actionId]);
  const repository = workspaceReadRepository();
  const [versions, runs, measurements, scanInputs] = await read("action detail", () => Promise.all([
    repository.versions(ctx.workspace.id, [actionId], ctx.membership.userId),
    repository.runs(ctx.workspace.id, [actionId]),
    repository.measurements(ctx.workspace.id, actionId),
    loadScanInputEvidence(ctx.membership, ctx.workspace.id, row),
  ]));
  // Resolved live, so a row derived before the evidence-aware rule stops
  // reporting an input the workspace can already answer.
  const [action] = await overviewsFor(ctx, [row], scanInputs.map((entry) => entry.key));
  const brand = await getBrand(ctx.workspace.id);
  const [businessContext, faqQuestions] = await Promise.all([
    buildBusinessContext(ctx, row, action, brand),
    buildFaqQuestions(ctx, row, brand),
  ]);
  return {
    action, offerId: row.offer_id ?? null, versions, runs, measurements, scanInputs, businessContext, faqQuestions,
    profile: { ready: brand.voiceConfigured === true, facts: brand.facts },
    ownerAnswers: ownerTypedAnswers({
      requiredInputs: Array.isArray(row.required_inputs) ? (row.required_inputs as string[]) : [],
      provided: row.provided_inputs && typeof row.provided_inputs === "object" ? (row.provided_inputs as Record<string, unknown>) : {},
      faqKeys: new Set(faqQuestions.map((q) => q.key)),
      brand: { voice: brand.voice, languages: brand.languages, approvedClaims: brand.approvedClaims },
    }),
  };
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

function metricCards(head: SnapshotRecord | null, base: SnapshotRecord | null, diff: ScanDiffRow | null): MetricCard[] {
  if (!head) return [];
  return METRIC_CARD_KEYS.filter(key => !key.startsWith("aeo.") || head.metrics[key] !== undefined ||
    (key === "aeo.v2.ai_cited_answers" && head.metrics["aeo.v2.ai_answers"] !== undefined)).map((metricKey) => {
    const after = head.metrics[metricKey] ?? null;
    const comparable = diff?.comparable && base && head.scoringVersion && head.scoringVersion === base.scoringVersion &&
      base.workspaceId === head.workspaceId && base.locationId === head.locationId && base.market === head.market &&
      diff.base_job_id === base.jobId && diff.head_job_id === head.jobId &&
      (metricKey.startsWith("website.") || diff.intersection_modules.includes(metricKey.split(".")[0])) &&
      comparableSearchMetric(metricKey, base.metrics, head.metrics);
    const before = comparable && base ? base.metrics[metricKey] ?? null : null;
    const known = comparable && before !== null && after !== null;
    return {
      metricKey,
      denominator: metricKey === "aeo.v2.ai_mentions" ? head.metrics["aeo.v2.ai_answers"]
        : metricKey === "aeo.v2.ai_cited_answers" ? head.metrics["aeo.v2.citation_answers"] : undefined,
      before,
      after,
      delta: known ? Math.round((after - before) * 10) / 10 : null,
      factType: known ? "Observed" : "Unknown",
      observedAt: head.observedAt,
    };
  });
}

async function locationSummaries(ctx: WorkspaceContext): Promise<InsightsLocationSummary[]> {
  const out: InsightsLocationSummary[] = [];
  for (const location of ctx.locations) {
    const [latest] = await loadSnapshotsForLocation(ctx.workspace.id, location.id, 1);
    let diff: ScanDiffRow | null = null;
    let failed = false;
    try { diff = await loadDiffById(latest?.diffId ?? null, ctx.workspace.id, latest?.jobId ?? null); }
    catch { failed = true; /* Summary comparison is unknown, not an empty first scan. */ }
    let context: SnapshotComparisonContext | null = null;
    if (latest && !failed && latest.workspaceId === ctx.workspace.id && latest.locationId === location.id) {
      try {
        context = await snapshotComparisonContext(getPool(), {
          workspaceId: ctx.workspace.id, locationId: location.id, jobId: latest.jobId,
          baseJobId: diff?.base_job_id ?? null,
        });
      } catch { /* Keep the summary unknown. */ }
    }
    const state = latest ? classifyComparison({ head: latest, diff, context, lookupFailed: failed }) : null;
    out.push({
      location,
      score: latest?.overallScore ?? null,
      coverage: latest ? latest.coverage : null,
      comparable: state ? state.kind === "ready" ? true : state.kind === "incompatible" ? false : null : null,
      observedAt: latest?.observedAt ?? null,
      comparisonState: state,
    });
  }
  return out;
}

export async function getInsights(ctx: WorkspaceContext, scope: LocationScope): Promise<InsightsModel> {
  const location = resolveLocation(ctx, scope);
  const perLocation = await locationSummaries(ctx);
  if (!location) {
    return {
      locationSlug: "all",
      location: null,
      series: [],
      trend: buildTrendModel(null),
      aeoTrend: buildAeoTrendModel([]),
      metricCards: [],
      ledgerComparable: false,
      ledger: { resolved: [], regressed: [], decayed: [] },
      perLocation,
      deliveries: [],
      comparisonState: null,
    };
  }

  const snapshots = await loadSnapshotsForLocation(ctx.workspace.id, location.id, 12);
  const diffs = new Map<string, ScanDiffRow | null>();
  const head = snapshots[0] ?? null;
  let headLookupFailed = false;
  for (const snapshot of snapshots) {
    try { diffs.set(snapshot.id, await loadDiffById(snapshot.diffId, ctx.workspace.id, snapshot.jobId)); }
    catch {
      diffs.set(snapshot.id, null);
      if (snapshot.id === head?.id) headLookupFailed = true;
    }
  }
  const headDiff = head ? diffs.get(head.id) ?? null : null;
  let headContext: SnapshotComparisonContext | null = null;
  if (head && !headLookupFailed && head.workspaceId === ctx.workspace.id && head.locationId === location.id) {
    try {
      headContext = await snapshotComparisonContext(getPool(), {
        workspaceId: ctx.workspace.id, locationId: location.id, jobId: head.jobId,
        baseJobId: headDiff?.base_job_id ?? null,
      });
    } catch { headLookupFailed = true; }
  }
  const comparisonState = head
    ? classifyComparison({ head, diff: headDiff, context: headContext, lookupFailed: headLookupFailed })
    : null;
  const usableHeadDiff = comparisonState?.kind === "ready" || comparisonState?.kind === "incompatible"
    ? headDiff : null;
  const series: InsightsSeriesPoint[] = [...snapshots].reverse().map((snapshot, index, chronological) => {
    const diff = snapshot.id === head?.id ? usableHeadDiff : diffs.get(snapshot.id) ?? null;
    const previous = chronological[index - 1];
    return {
      snapshotId: snapshot.id,
      observedAt: snapshot.observedAt,
      score: snapshot.overallScore,
      coverage: snapshot.coverage,
      comparable: Boolean(diff?.comparable && previous && snapshot.comparableTo === previous.id && diff.base_job_id === previous.jobId),
      incomparableReason: diff && !diff.comparable ? diff.incomparable_reason : null,
    };
  });
  const base = head?.comparableTo ? snapshots.find((s) => s.id === head.comparableTo) ?? null : null;

  const repository = workspaceReadRepository();
  const jobIds = snapshots.map((s) => s.jobId);
  const [aeoRows, deliveries] = await Promise.all([
    read("aeo rows", () => repository.aeoSnapshots(ctx.workspace.id, jobIds, location.id)),
    read("deliveries", () => repository.deliveries(ctx.workspace.id, location.id, 20)),
  ]);

  return {
    locationSlug: location.slug,
    location,
    series,
    trend: buildTrendModel(toStoredDiff(usableHeadDiff)),
    aeoTrend: buildAeoTrendModel(aeoRows.filter(row => {
      const point = snapshots.find(snapshot => snapshot.jobId === row.job_id);
      const key = row.surface === "organic" ? "aeo.v2.organic_rank" : "aeo.v2.ai_mentions";
      return head && point && comparableSearchMetric(key, point.metrics, head.metrics) &&
        (point === head || (point === base && usableHeadDiff?.comparable && usableHeadDiff.intersection_modules.includes("aeo")));
    })),
    metricCards: metricCards(head, base, usableHeadDiff),
    ledgerComparable: Boolean(usableHeadDiff?.comparable),
    ledger: usableHeadDiff?.comparable ? { resolved: usableHeadDiff.resolved_findings, regressed: usableHeadDiff.regressed_findings, decayed: usableHeadDiff.decayed_findings } : { resolved: [], regressed: [], decayed: [] },
    perLocation,
    deliveries,
    headModuleStates: head?.moduleStates ?? null,
    headIntersectionModules: usableHeadDiff?.comparable ? usableHeadDiff.intersection_modules ?? [] : [],
    comparisonState,
    comparisonHeadJobId: head?.jobId,
  };
}

// ---------------------------------------------------------------------------
// Activity, calendar, notifications
// ---------------------------------------------------------------------------

export async function getActivity(ctx: WorkspaceContext, opts: { limit?: number; verificationFor?: { actionId: string; locationId: string | null } } = {}): Promise<AuditEventRow[]> {
  return read("activity", () => opts.verificationFor
    ? workspaceReadRepository().activity(ctx.workspace.id, opts.limit ?? 100, opts.verificationFor)
    : workspaceReadRepository().activity(ctx.workspace.id, opts.limit ?? 100));
}

export async function getCalendar(ctx: WorkspaceContext, scope:LocationScope='all'): Promise<CalendarModel> {
  const repository = workspaceReadRepository();
  const selected=resolveLocation(ctx,scope);
  const locations=ctx.locations.filter(l=>(!selected || l.id===selected.id) && inLocationScope(ctx.membership,l.id));
  const locationIds = locations.filter(l => l.placeId).map(l => l.id);
  const [schedules, rows] = await Promise.all([
    read("schedules", () => repository.schedules(ctx.workspace.id, locationIds, ctx.membership.userId)),
    loadActionRows(ctx.workspace.id, { states: OPEN_STATES,locationId:selected?.id ?? null }),
  ]);
  const byLocation = new Map(locations.map(l => [l.id, l]));
  const dueRows = rows.filter((r) => r.due_at && (!selected || !r.location_id || r.location_id===selected.id) && inLocationScope(ctx.membership,r.location_id)).sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)));
  return {
    nextScans: schedules.filter(s=>byLocation.has(s.location_id)).map((s) => ({
      locationId: s.location_id,
      locationName: byLocation.get(s.location_id)?.name ?? null,
      locationSlug:byLocation.get(s.location_id)?.slug,
      placeId: s.place_id,
      anniversaryDay: cadenceDay(s),
      cadence: s.cadence,
      nextDueAt: s.next_run_at,
    })),
    dueActions: await overviewsFor(ctx, dueRows),
  };
}

export async function getNotifications(ctx: WorkspaceContext): Promise<NotificationsModel> {
  const repository = workspaceReadRepository();
  const [inApp, prefs, mySwitches] = await read("notifications", () => Promise.all([
    repository.notifications(ctx.workspace.id, ctx.membership.userId),
    repository.notificationPreferences(ctx.workspace.id),
    mailOutboxRepository(getPool()).memberSwitches(ctx.workspace.id, ctx.membership.userId),
  ]));
  const email = {
    rescanComplete: prefs?.notify_rescan_complete ?? true,
    regressionAlert: prefs?.notify_regression_alert ?? true,
    monthlyDigest: prefs?.notify_monthly_digest ?? true,
  };
  const myEmails = {
    rescanComplete: mySwitches?.rescanComplete ?? false,
    regressionAlert: mySwitches?.regressionAlert ?? false,
  };
  // The address mail is actually sent to (app_users.email via
  // memberSwitches), never ctx.account.email -- that is
  // workspace_members.email (the invite address, e.g. `row.email` in
  // lib/auth.ts's decideMembership), which the outbox never reads and can
  // differ from the address the member signs in and receives mail with.
  const myAddress = mySwitches?.address || null;
  return {
    inApp,
    email,
    role: ctx.membership.role,
    mailState: memberMailState({
      open: mailAvailability().open,
      paused: pauseState().mail,
      address: myAddress,
      allowlist: parseRecipientAllowlist(process.env.MAIL_RECIPIENT_ALLOWLIST),
      gates: email,
      mine: myEmails,
    }),
    myEmails,
    myAddress,
  };
}

/** Template channel lookup shared with the actions page filter. */
export function channelOf(templateKey: TemplateKey): ActionFilters["channel"] {
  return TEMPLATE_CHANNEL.get(templateKey);
}
