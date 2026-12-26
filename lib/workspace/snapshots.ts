import type { SnapshotComparisonContext, SnapshotRepository } from "@/lib/repositories/snapshots";
import { WEIGHTS } from "@sme-scanner/scoring";
import { ambiguousInstagramFinding, limitedInstagramModule, publicInstagram, unavailableInstagram } from "@/lib/scan/instagram-limit";
import { runWebsiteChecks, type WebsiteChecks } from "@/lib/website/checks";
import { deriveMetrics, type SnapshotMetrics } from "./metrics";
import { deriveModuleStates, type ModuleStates } from "./module-states";

export type { ModuleState, ModuleStateKey, ModuleStates, ProviderState } from "./module-states";
export type { MetricKey, SnapshotMetrics } from "./metrics";
export type { WebsiteChecks } from "@/lib/website/checks";

/**
 * Workspace snapshots (CLAUDE.md §3.5): one `scan_snapshots` row per finished
 * job that belongs to a workspace. It carries workspace *metrics* and module
 * states copied from the job — never a second score. Comparability is read
 * from `scan_diffs` (written by scan-engine), not recomputed here.
 */
export interface SnapshotRecord {
  id: string;
  jobId: string;
  workspaceId: string | null;
  locationId: string | null;
  market: "hk" | "tw";
  observedAt: string;
  scoringVersion: string | null;
  overallScore: number | null;
  coverage: number;
  moduleStates: ModuleStates;
  metrics: SnapshotMetrics;
  websiteChecks: WebsiteChecks | null;
  comparableTo: string | null;
  diffId: string | null;
  createdAt: string;
}

export interface ScanSnapshotRow {
  id: string;
  job_id: string;
  workspace_id: string | null;
  location_id: string | null;
  market: string;
  observed_at: string;
  scoring_version: string | null;
  overall_score: number | string | null;
  coverage: number | string;
  module_states: unknown;
  metrics: unknown;
  website_checks: unknown;
  comparable_to: string | null;
  diff_id: string | null;
  created_at: string;
}

export interface ScanDiffRow {
  id: string;
  base_job_id: string;
  head_job_id: string;
  comparable: boolean;
  incomparable_reason: string | null;
  composite_withheld_reason: string | null;
  intersection_modules: string[];
  composite_base: number | string | null;
  composite_head: number | string | null;
  composite_delta: number | string | null;
  resolved_findings: string[];
  regressed_findings: string[];
  decayed_findings: string[];
  lost_coverage: string[];
  gained_coverage: string[];
  created_at: string;
}

export type ComparisonStateKind =
  | "first_scan" | "no_place" | "pending_base" | "pending_diff" | "incompatible" | "failed" | "ready";
export interface ComparisonState {
  kind: ComparisonStateKind;
  reason: string | null;
}

export function classifyComparison(input: {
  head: SnapshotRecord;
  diff: ScanDiffRow | null;
  context: SnapshotComparisonContext | null;
  lookupFailed?: boolean;
}): ComparisonState {
  if (input.lookupFailed) return { kind: "failed", reason: "lookup_failed" };
  const { head, diff, context } = input;
  if (!context) return { kind: "failed", reason: "scope_unavailable" };
  if (context.status !== "done" && context.status !== "partial") return { kind: "failed", reason: "scan_not_complete" };
  if (!context.placeId) return { kind: "no_place", reason: null };
  if (!diff) {
    if (!context.baseJobId) {
      if (context.pendingBase) return { kind: "pending_base", reason: null };
      return head.diffId ? { kind: "failed", reason: "scope_mismatch" } : { kind: "first_scan", reason: null };
    }
    return context.baseSnapshotId ? { kind: "pending_diff", reason: null } : { kind: "pending_base", reason: null };
  }
  if (diff.head_job_id !== head.jobId || !context.baseJobId || context.baseJobId !== diff.base_job_id) {
    return { kind: "failed", reason: "scope_mismatch" };
  }
  if (!diff.comparable) return { kind: "incompatible", reason: diff.incomparable_reason ?? diff.composite_withheld_reason };
  if (head.diffId === diff.id && head.comparableTo && head.comparableTo === context.baseSnapshotId &&
    context.linkedBaseJobId === diff.base_job_id) return { kind: "ready", reason: null };
  return context.baseSnapshotId ? { kind: "pending_diff", reason: null } : { kind: "pending_base", reason: null };
}

export interface SnapshotJobRow {
  id: string;
  place_id?: string | null;
  workspace_id: string | null;
  location_id: string | null;
  region: string | null;
  status: string;
  completed_at: string | null;
  created_at: string;
  scoring_version: string | null;
  overall_score: number | string | null;
  score_coverage: number | string | null;
  module_results: unknown;
  module_scores: unknown;
  raw_data: unknown;
  input_snapshot: unknown;
  website_url?: string | null;
}

export interface BuildSnapshotOptions {
  /** Completion/recovery only uses saved evidence; missing website checks remain unavailable. */
  persistedOnly?: boolean;
  /**
   * Checks the caller already collected, outside any transaction.
   *
   * The completion path must stay `persistedOnly` -- it runs inside the
   * completion transaction, holding row locks -- so this is the only way a
   * post-scan snapshot can carry website evidence. Without it the checks ran
   * once at claim time and never again: every later snapshot recorded the
   * website as unmeasured forever, coverage silently fell from 4 of 4 to 3 of
   * 4 on the first rescan, and `website.checks_passed` -- the metric behind
   * both `website-basics` and `menu-translation` -- never had an after value,
   * so those two templates could not close the prove-change loop.
   *
   * `null` means the caller had nothing to collect (no URL, or not a workspace
   * job). An `evaluated: 0` value means the caller did fetch and the site
   * could not be read. Those are different states and both are truthful.
   */
  websiteChecks?: WebsiteChecks | null;
  fetchWebsite?: (url: string) => Promise<WebsiteChecks>;
  now?: Date;
}

const EMPTY_STATE = { status: "unavailable", confidence: "none", limitationCode: null, score: null } as const;

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function limitedCoverage(value: number | string | null, gbp: ModuleStates["google_business"], aeo: ModuleStates["search_ai"]): number {
  const stored = toNumber(value);
  const independent = (gbp.status === "measured" ? WEIGHTS.gbp : 0) + (aeo.status === "measured" ? WEIGHTS.aeo : 0);
  return stored !== null && stored >= 0 && stored <= 1 ? Math.min(stored, independent) : 0;
}

/** The job's website URL, whichever of the three places it was recorded in. */
export function websiteUrlOf(job: { website_url?: string | null; input_snapshot: unknown; raw_data: unknown }): string | null {
  if (typeof job.website_url === "string" && job.website_url.trim()) return job.website_url.trim();
  const snapshot = asRecord(job.input_snapshot);
  for (const key of ["websiteUrl", "website_url"]) {
    const value = snapshot?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  const website = asRecord(asRecord(asRecord(job.raw_data)?.aeo)?.website);
  return typeof website?.url === "string" && website.url.trim() ? website.url.trim() : null;
}

export function linkComparable(diff: ScanDiffRow | null, snapshotIdForBaseJob: string | null): { comparableTo: string | null; diffId: string | null } {
  if (!diff) return { comparableTo: null, diffId: null };
  return { diffId: diff.id, comparableTo: diff.comparable ? snapshotIdForBaseJob : null };
}

export function rowToSnapshot(row: ScanSnapshotRow): SnapshotRecord {
  const states = asRecord(row.module_states) ?? {};
  const pick = (key: string) => (asRecord(states[key]) as ModuleStates[keyof ModuleStates] | null) ?? { ...EMPTY_STATE };
  const metrics = (asRecord(row.metrics) as SnapshotMetrics | null) ?? {};
  const instagram = pick("instagram");
  const google = pick("google_business");
  const search = pick("search_ai");
  const limited = instagram.status === "measured" && (metrics["ig.highlights_count"] === 0 ||
    metrics["ig.reels_count"] === 0 || metrics["ig.followers"] === 0);
  return {
    id: row.id,
    jobId: row.job_id,
    workspaceId: row.workspace_id,
    locationId: row.location_id,
    market: row.market === "tw" ? "tw" : "hk",
    observedAt: row.observed_at,
    scoringVersion: row.scoring_version,
    overallScore: limited ? null : toNumber(row.overall_score),
    coverage: limited ? limitedCoverage(row.coverage, google, search) : toNumber(row.coverage) ?? 0,
    moduleStates: { google_business: google, instagram: limited ? unavailableInstagram : instagram, search_ai: search, website: pick("website") },
    metrics: limited ? Object.fromEntries(Object.entries(metrics).filter(([key]) => !key.startsWith("ig."))) : metrics,
    websiteChecks: (asRecord(row.website_checks) as WebsiteChecks | null) ?? null,
    comparableTo: limited ? null : row.comparable_to,
    diffId: limited ? null : row.diff_id,
    createdAt: row.created_at,
  };
}

export async function loadSnapshotForJob(repo: SnapshotRepository, jobId: string): Promise<SnapshotRecord | null> {
 const row = await repo.forJob(jobId); return row ? rowToSnapshot(row) : null;
}
export async function loadSnapshotById(repo: SnapshotRepository, id: string): Promise<SnapshotRecord | null> {
 const row = await repo.byId(id); return row ? rowToSnapshot(row) : null;
}
export async function loadDiffForHeadJob(repo: SnapshotRepository, jobId: string): Promise<ScanDiffRow | null> {
 return repo.diff(jobId);
}

/**
 * Saved evidence first, then whatever the caller collected before entering its
 * transaction, then a live fetch -- which only a caller running outside one may
 * ask for. Recovery stays collector-free by construction: it supplies neither.
 */
async function resolveWebsiteChecks(
  existing: SnapshotRecord | null,
  websiteUrl: string | null,
  opts: BuildSnapshotOptions,
): Promise<WebsiteChecks | null> {
  if (existing) return existing.websiteChecks;
  if (opts.websiteChecks !== undefined) return opts.websiteChecks;
  if (!websiteUrl || opts.persistedOnly) return null;
  return (opts.fetchWebsite ?? runWebsiteChecks)(websiteUrl);
}

/**
 * Build the snapshot for one workspace-linked job. Retries preserve evidence
 * and repair missing audit/link records; they do not re-fetch a saved website. Throws `snapshot_requires_workspace` for an unattached job, so a
 * public scan can never grow workspace rows (guardrail 15).
 */
export async function buildSnapshot(repo: SnapshotRepository, jobId: string, opts: BuildSnapshotOptions = {}): Promise<SnapshotRecord> {
  const now = opts.now ?? new Date();
  const job = await repo.job(jobId);
  if (!job) throw new Error("snapshot_job_not_found");
  if (!job.workspace_id) throw new Error("snapshot_requires_workspace");

  // Also supports one completion transaction client; do not queue concurrent queries on it.
  const findings = await repo.findings(jobId);
  const aeoRows = await repo.aeo(jobId);
  const diff = await loadDiffForHeadJob(repo, jobId);
  const existing = await loadSnapshotForJob(repo, jobId);

  if (existing && (existing.workspaceId !== job.workspace_id || existing.locationId !== job.location_id)) {
    throw new Error("snapshot_scope_mismatch");
  }
  let baseSnapshotId: string | null = null;
  if (diff?.comparable) {
    const base = await loadSnapshotForJob(repo, diff.base_job_id);
    baseSnapshotId = base?.workspaceId === job.workspace_id && base.locationId === job.location_id ? base.id : null;
  }
  if (existing && existing.diffId === (diff?.id ?? null) && existing.comparableTo === baseSnapshotId) {
    await repo.ensureAudit(existing);
    return existing;
  }
  const websiteUrl = websiteUrlOf(job);
  const websiteChecks = await resolveWebsiteChecks(existing, websiteUrl, opts);

  const moduleStates = existing?.moduleStates ?? deriveModuleStates(job, websiteChecks, Boolean(websiteUrl));
  const limited = limitedInstagramModule(job.module_results) || findings.some(ambiguousInstagramFinding) ||
    (moduleStates.instagram.status === "measured" && !publicInstagram(asRecord(job.raw_data)?.ig));
  if (limited) moduleStates.instagram = unavailableInstagram;
  if (!existing && opts.persistedOnly && websiteUrl && !websiteChecks) {
    moduleStates.website = { ...moduleStates.website, limitationCode: "WEBSITE_CHECKS_NOT_RECORDED" };
  }
  const metrics = existing?.metrics ?? deriveMetrics({
    rawData: { ...asRecord(job.raw_data),
      ...(moduleStates.instagram.status === "measured" ? {} : { ig: null }),
      ...(moduleStates.search_ai.status === "measured" ? {} : { aeo: null }) },
    identity: { workspaceId: job.workspace_id, locationId: job.location_id, placeId: job.place_id ?? null,
      market: job.region, scoringVersion: job.scoring_version },
    findings: findings,
    aeoRows: aeoRows,
    websiteChecks,
    now,
  });

  const link = linkComparable(limited ? null : diff, baseSnapshotId);

  const row = {
    job_id: jobId,
    workspace_id: job.workspace_id,
    location_id: job.location_id,
    market: job.region === "tw" ? "tw" : "hk",
    observed_at: existing?.observedAt ?? job.completed_at ?? job.created_at,
    scoring_version: job.scoring_version,
    overall_score: limited ? null : toNumber(job.overall_score),
    coverage: limited ? limitedCoverage(existing?.coverage ?? job.score_coverage, moduleStates.google_business, moduleStates.search_ai)
      : existing?.coverage ?? toNumber(job.score_coverage) ?? 0,
    module_states: moduleStates,
    metrics,
    website_checks: websiteChecks,
    comparable_to: link.comparableTo,
    diff_id: link.diffId,
  };

  const saved = await repo.save(row);

  const snapshot = rowToSnapshot(saved);
  await repo.ensureAudit(snapshot);
  return snapshot;
}
