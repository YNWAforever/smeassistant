import type { RescanRepository } from "@/lib/repositories/rescan";
import { jobsRepository } from "@/lib/repositories/jobs";
import type { IgMatchProvenance } from "@sme-scanner/contracts";
// Type only. The value imports are deliberately gone: this module must not be
// able to name a consent type or read the published policy version, because
// being able to do so is exactly how it came to write a consent record nobody
// had been asked for.
import { type ScanConsentRecord } from "@/lib/scan/consent";
import { buildScanConsentInsert, buildScanJobInsert, type ScanStartInput } from "@/lib/scan/start-job";
import { buildScheduleInsert, type SchedulableJob, type ScheduleRefusal } from "@/lib/scheduler/create-schedule";
import { recordNeonEvent } from "@/lib/workspace/audit";
import { scanStartedEvent } from "@/lib/analytics/scan-events";
import { ScanBudgetRefusal } from "@/lib/budgets/scan";
import { normalizeInstagramHandle } from "@/lib/scanner/ig-search/handle";
import { ScanInputConflict, type CurrentInstagram, type LocationInstagram } from "./location-instagram";

/**
 * Owner "Rescan now" (CLAUDE.md §3.2.3, Phase 6 item 1): queue a new
 * `audit_jobs` row from the location's last finished scan, attributed to the
 * workspace and location, with `parent_job_id` pointing at that scan so
 * scan-engine's diff step compares the pair. The client then POSTs
 * `/api/scan/process { jobId }` exactly as the public funnel does. This is
 * still the only path that ever calls this function: `app/api/cron/dispatch`
 * (docs/superpowers/specs/2026-09-13-scan-scheduler-trigger-design.md) reads
 * the monthly `scan_schedules` cadence and reminds the owner it's due, but
 * deliberately never calls `enqueueRescan` itself -- the consent gate this
 * route satisfies cannot be satisfied by a machine, so the owner still has to
 * click the button.
 *
 * The rebuilt input mirrors upstream's lib/scheduler/enqueue.ts: only the v2
 * `input_snapshot` envelope carries a confirmed identity, so a v1 snapshot is
 * refused rather than re-scanning a merchant the scanner can no longer
 * positively identify.
 */
const IG_MATCH_PROVENANCE = new Set<string>(["manual_typed", "picker_confirmed", "gbp_cross_referenced"]);
const LOCALES = new Set<string>(["en", "zh-HK", "zh-TW"]);
const OBJECTIVES = new Set<string>(["more_leads", "better_visibility", "improve_trust", "understand_performance"]);
const CONFIDENCES = new Set<string>(["high", "medium", "low"]);

export interface RescanSourceJob extends SchedulableJob {
  workspace_id: string | null;
  location_id: string | null;
  location_place_id: string | null;
  market: string;
  instagram: LocationInstagram;
}

export type RescanRefusal = "no_finished_job" | "snapshot_not_v2" | "scan_input_conflict" | "insert_failed" | "at_capacity" | "workspace_scan_budget_reached" | "paused";

export type EnqueueRescanResult =
  | { ok: true; jobId: string; sourceJob: RescanSourceJob; existing?: true }
  | { ok: false; reason: RescanRefusal };

function requiredString(snapshot: Record<string, unknown>, key: string): string {
  const value = snapshot[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`snapshot is missing ${key}`);
  return value.trim();
}

function optionalString(snapshot: Record<string, unknown>, key: string): string | null {
  const value = snapshot[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).map((item) => item.trim()) : [];
}

/**
 * Rebuild a `ScanStartInput` from a v2 `input_snapshot` so the rescan inserts
 * exactly the row `POST /api/scan/start` would have, plus `parentJobId`.
 * Throws on a non-v2 envelope or a missing required field.
 */
export function scanInputFromSnapshot(raw: unknown, parentJobId: string, instagram: CurrentInstagram): ScanStartInput {
  const snapshot = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!snapshot || snapshot.version !== 2) throw new Error("snapshot must be the v2 envelope");

  const market = requiredString(snapshot, "market").toUpperCase();
  if (market !== "HK" && market !== "TW") throw new Error("snapshot market is invalid");
  const locale = requiredString(snapshot, "locale");
  if (!LOCALES.has(locale)) throw new Error("snapshot locale is invalid");
  const objective = requiredString(snapshot, "objective");
  if (!OBJECTIVES.has(objective)) throw new Error("snapshot objective is invalid");

  const placeId = optionalString(snapshot, "placeId");
  const dataId = optionalString(snapshot, "dataId");
  const dataCid = optionalString(snapshot, "dataCid");
  const hasProviderIdentity = Boolean(placeId || dataId || dataCid);
  const manualEntry = snapshot.manualEntry === true || snapshot.continueWithoutPlace === true || !hasProviderIdentity;
  const confidence = optionalString(snapshot, "placeMatchConfidence");
  const instagramHandle = instagram.handle ?? "";
  const previousHandle = normalizeInstagramHandle(optionalString(snapshot, "instagramHandle") ?? "");
  const provenance = optionalString(snapshot, "instagramMatchProvenance");

  return {
    businessName: requiredString(snapshot, "businessName"),
    instagramHandle,
    instagramMatchProvenance: instagramHandle && instagram.revision > 0 ? "manual_typed"
      : instagramHandle === previousHandle && provenance && IG_MATCH_PROVENANCE.has(provenance) ? (provenance as IgMatchProvenance) : null,
    websiteUrl: optionalString(snapshot, "websiteUrl") ?? "",
    industry: requiredString(snapshot, "industry"),
    district: requiredString(snapshot, "district"),
    locale: locale as ScanStartInput["locale"],
    market,
    objective: objective as ScanStartInput["objective"],
    placeId,
    dataId,
    dataCid,
    placeMatchConfidence: confidence && CONFIDENCES.has(confidence) ? (confidence as ScanStartInput["placeMatchConfidence"]) : null,
    provider: hasProviderIdentity && !manualEntry ? "serpapi" : null,
    manualEntry,
    alternateNames: stringList(snapshot.alternateNames).slice(0, 10),
    address: optionalString(snapshot, "address") ?? "",
    mapsUrl: optionalString(snapshot, "mapsUrl") ?? "",
    facebookUrl: optionalString(snapshot, "facebookUrl") ?? "",
    parentJobId,
    // A rescan is a workspace action, not a funnel answer, and the workspace
    // is already claimed -- there is no "compatible action after claim" step
    // left for an intent to drive.
    userRole: null,
    intent: null,
  };
}

/** The location's newest finished (`done|partial`) job, or null. */
export async function loadLatestFinishedJob(repo: RescanRepository, workspaceId: string, locationId: string): Promise<RescanSourceJob | null> {
 return repo.latestFinishedJob(workspaceId, locationId);
}

export interface EnqueueRescanInput {
  workspaceId: string;
  locationId: string;
  actorId: string;
  /**
   * The caller's analytics session. scan_started is written with the job, so a
   * rescan needs one too -- otherwise every rescan would show in the
   * reconciliation as a lost event that was never going to exist.
   */
  anonymousSessionId: string;
  /**
   * Parsed and version-checked by the route via `parseScanConsent`, exactly as
   * the scan wizard does. Required rather than optional-with-a-default so the
   * compiler enumerates every caller: a default is how this became a record of
   * an agreement nobody was shown.
   */
  consent: ScanConsentRecord;
  now?: Date;
  locale?: string | null;
  ipHash?: string | null;
}

export async function enqueueRescan(repo: RescanRepository, input: EnqueueRescanInput): Promise<EnqueueRescanResult> {
  const sourceJob = await loadLatestFinishedJob(repo, input.workspaceId, input.locationId);
  if (!sourceJob) return { ok: false, reason: "no_finished_job" };
  const { instagram } = sourceJob;
  if (!instagram || instagram.state === "conflict" || sourceJob.workspace_id !== input.workspaceId || sourceJob.location_id !== input.locationId) {
    return { ok: false, reason: "scan_input_conflict" };
  }

  let scanInput: ScanStartInput;
  try {
    scanInput = scanInputFromSnapshot(sourceJob.input_snapshot, sourceJob.id, instagram);
  } catch {
    return { ok: false, reason: "snapshot_not_v2" };
  }
  if (scanInput.market.toLowerCase() !== sourceJob.market || scanInput.placeId !== sourceJob.place_id || scanInput.placeId !== sourceJob.location_place_id) {
    return { ok: false, reason: "scan_input_conflict" };
  }

  // Server-side attribution only (CLAUDE.md 3.2.2): workspace_id + location_id
  // come from the authorized membership, never from a request body.
  const previousHandle = normalizeInstagramHandle(optionalString(sourceJob.input_snapshot ?? {}, "instagramHandle") ?? "");
  const row = buildScanJobInsert(scanInput, {
    workspaceId: input.workspaceId, locationId: input.locationId,
    instagramInput: { state: instagram.state, revision: instagram.revision, identityChanged: instagram.handle !== previousHandle },
  });
  // A rescan is the second writer of audit_jobs and must not become a consent
  // hole. It records a FRESH row rather than copying the parent job's.
  //
  // The consent is SUPPLIED by the caller, never synthesised here. This module
  // used to build the record itself -- granted:true, stamped with whatever
  // version was currently published -- which recorded a policy-versioned
  // agreement the owner had never been shown, and would have kept recording one
  // after a policy change nobody had accepted. The route now parses it from the
  // request through the same `parseScanConsent` contract the scan wizard uses,
  // so a submitted version that no longer matches the published one is refused
  // rather than silently restamped (guardrail 13).
  let created: { id: string; replayed?: boolean };
  try {
    created = await jobsRepository.insert(row, buildScanConsentInsert(input.consent), {
      anonymousSessionId: input.anonymousSessionId,
      event: scanStartedEvent(scanInput.market, scanInput.locale),
    }, { workspaceId: input.workspaceId, locationId: input.locationId, actorId: input.actorId, instagram });
  }
  catch (error) {
    if (error instanceof ScanInputConflict) return { ok: false, reason: "scan_input_conflict" };
    // P3.5a: refused before anything was written, and already logged by the
    // admission check, so it is neither a failure nor worth a second log line.
    // P3.5d: the incident pause is reported the same way, distinguished by scope.
    if (error instanceof ScanBudgetRefusal) {
      return {
        ok: false,
        reason: error.scope === "scan_paused" ? "paused" : error.scope === "scan_workspace" ? "workspace_scan_budget_reached" : "at_capacity",
      };
    }
    console.error("[workspace/rescan] job insert failed", { category: "rescan_insert_failed" });
    return { ok: false, reason: "insert_failed" };
  }
  // F-13: this location's previous rescan is still under way. Nothing new was
  // written -- no job, consent, budget admission or audit row -- so there is
  // nothing to record here either.
  if (created.replayed) return { ok: true, jobId: created.id, sourceJob, existing: true };

  await recordNeonEvent( {
    workspaceId: input.workspaceId,
    locationId: input.locationId,
    actorType: "user",
    actorId: input.actorId,
    event: "scan.queued",
    entityType: "audit_job",
    entityId: created.id,
    locale: input.locale ?? null,
    ipHash: input.ipHash ?? null,
    payload: { parent_job_id: sourceJob.id, trigger: "rescan", instagram_revision: instagram.revision, instagram_state: instagram.state },
  });

  // The public funnel deliberately emits no audit_events row for consent:
  // AuditEventInput.workspaceId is a required string and an anonymous scan has
  // no workspace, so consent_records is the record of truth there. On the
  // rescan path a workspace exists, so the owner sees the consenting act in
  // their Activity feed.
  await recordNeonEvent({
    workspaceId: input.workspaceId,
    locationId: input.locationId,
    actorType: "user",
    actorId: input.actorId,
    event: "consent.public_evidence",
    entityType: "audit_job",
    entityId: created.id,
    locale: input.locale ?? null,
    ipHash: input.ipHash ?? null,
    // Passed through, never re-resolved: reading the published version again
    // here could stamp the audit row with a different version from the
    // consent_records row written moments earlier.
    payload: { policy_version: input.consent.policyVersion, trigger: "rescan" },
  });

  return { ok: true, jobId: created.id, sourceJob };
}

export type EnsureScheduleOutcome =
  | { created: true }
  | { created: false; reason: "exists" | ScheduleRefusal | "insert_failed" | "lookup_failed" };

/**
 * Monthly cadence for paid workspaces: one `scan_schedules` row per placeId
 * (the column is unique), created from the source job the first time the
 * owner rescans. `created_by` is the acting owner — upstream's column name
 * says staff, but the schedule is the merchant's own. Refusals are returned,
 * logged by the caller, never fatal: the rescan itself has already landed.
 */
export async function ensureMonthlySchedule(
  repo: RescanRepository,
  input: { job: SchedulableJob; workspaceId: string; actorId: string; nowIso: string },
): Promise<EnsureScheduleOutcome> {
  const built = buildScheduleInsert({ job: input.job, staffUserId: input.actorId, nowIso: input.nowIso, workspaceId: input.workspaceId });
  if (!built.ok) return { created: false, reason: built.reason };

  try {
    if (await repo.scheduleExists(built.insert.place_id)) return { created: false, reason: "exists" };
  } catch { return { created: false, reason: "lookup_failed" }; }
  try { await repo.insertSchedule(built.insert); }
  catch (error) {
    if ((error as { code?: string } | null)?.code === "23505") return { created: false, reason: "exists" };
    return { created: false, reason: "insert_failed" };
  }
  return { created: true };
}
