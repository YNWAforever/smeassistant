import { createHash, randomBytes } from "crypto";
import { jobsRepository, ScanSubmissionConflict, type JobsRepository } from "@/lib/repositories/jobs";
import { SCAN_CONSENT_TYPE, parseScanConsent, type ScanConsentRecord } from "./consent";
import { TEMPLATES, type TemplateKey } from "@/lib/workspace/templates";
import type { IgMatchProvenance } from "@sme-scanner/contracts";
import type { ScanEvent } from "@sme-scanner/scan-engine";
import { scanStartedEvent } from "@/lib/analytics/scan-events";
import { ScanBudgetRefusal } from "@/lib/budgets/scan";
import { parseOptionalWebsiteUrl } from "./website-url";
import type { CurrentInstagram } from "@/lib/workspace/location-instagram";


/**
 * Validation and insert for `POST /api/scan/start`, lifted verbatim from
 * upstream's route handler so that server-side callers (the Phase 6 rescan
 * route) can queue a job through the same contract while attaching a
 * workspace. The HTTP route never forwards `workspace_id` / `location_id`
 * from a client body: attribution is a server-side decision (CLAUDE.md 3.2.2).
 */
export type ScanMarket = "HK" | "TW";
export type ScanLocale = "en" | "zh-HK" | "zh-TW";
export type ScanObjective = "more_leads" | "better_visibility" | "improve_trust" | "understand_performance";
export type PlaceMatchConfidence = "high" | "medium" | "low";

export interface ScanStartInput {
  businessName: string;
  instagramHandle: string;
  instagramMatchProvenance: IgMatchProvenance | null;
  websiteUrl: string;
  industry: string;
  district: string;
  locale: ScanLocale;
  market: ScanMarket;
  objective: ScanObjective;
  placeId: string | null;
  dataId: string | null;
  dataCid: string | null;
  placeMatchConfidence: PlaceMatchConfidence | null;
  provider: "serpapi" | null;
  manualEntry: boolean;
  alternateNames: string[];
  address: string;
  mapsUrl: string;
  facebookUrl: string;
  parentJobId: string | null;
  userRole: string | null;
  /**
   * P2.5 item 8: which outcome the visitor picked on the landing page
   * (matches an `actions.template_key`), carried through to `input_snapshot`
   * so a compatible action can be found and surfaced after claim. Not part of
   * upstream's contract -- app-specific, additive, and silently dropped when
   * unrecognised rather than rejected (same treatment as `ig_match_provenance`).
   */
  intent: TemplateKey | null;
}

/**
 * `status` is present only on the stale-policy branch, so every existing
 * failure assertion keeps matching exactly; the route defaults to 400.
 */
export type ScanStartParse =
  | { ok: true; input: ScanStartInput; consent: ScanConsentRecord; submissionKey?: string }
  | { ok: false; error: string; status?: 400 | 409 };

const IG_MATCH_PROVENANCE = new Set<string>(["manual_typed", "picker_confirmed", "gbp_cross_referenced"]);
const TEMPLATE_KEYS = new Set<string>(TEMPLATES.map((t) => t.key));
const LOCALES = new Set<string>(["en", "zh-HK", "zh-TW"]);
const OBJECTIVES = new Set<string>(["more_leads", "better_visibility", "improve_trust", "understand_performance"]);
const MAX_MARKET_LABEL = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** 32 random bytes as base64url is 43 characters; allow a little room either side. */
const SUBMISSION_KEY_RE = /^[A-Za-z0-9_-]{22,128}$/;

function isOptionalLimitedString(value: unknown, maxLength: number) {
  return value == null || (typeof value === "string" && value.trim().length <= maxLength);
}

function normalizeOptionalString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseAlternateNames(value: unknown): { valid: boolean; names: string[] } {
  if (value == null) return { valid: true, names: [] };
  if (!Array.isArray(value) || value.length > 10) return { valid: false, names: [] };
  if (value.some((name) => typeof name !== "string" || !name.trim() || name.trim().length > 160)) {
    return { valid: false, names: [] };
  }
  return { valid: true, names: value.map((name) => (name as string).trim()) };
}

function isOptionalHttpUrl(value: unknown) {
  if (value == null || value === "") return true;
  if (typeof value !== "string" || value.trim().length > 2048) return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Upstream's validation, same checks in the same order with the same error strings. */
export function parseScanStartBody(raw: unknown): ScanStartParse {
  const body: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};

  const businessName = typeof body.business_name === "string" ? body.business_name.trim() : "";
  const instagramHandle = typeof body.ig_handle === "string"
    ? body.ig_handle.trim().replace(/^@+/, "")
    : "";
  // A provenance with no handle is a claim about nothing, and an unrecognized
  // value is dropped rather than stored: input_snapshot feeds the confidence
  // grader, so an unknown string there would fall through to the manual ceiling
  // anyway while looking like real provenance in the record.
  const instagramMatchProvenance = instagramHandle
    && typeof body.ig_match_provenance === "string"
    && IG_MATCH_PROVENANCE.has(body.ig_match_provenance)
    ? (body.ig_match_provenance as IgMatchProvenance)
    : null;
  const website = parseOptionalWebsiteUrl(body.website_url);
  const websiteUrl = website.ok ? website.value ?? "" : "";
  const industry = typeof body.industry === "string" ? body.industry.trim() : "";
  const district = typeof body.district === "string" ? body.district.trim() : "";
  const locale = typeof body.locale === "string" ? body.locale : "";
  const market = body.market;
  const placeId = typeof body.place_id === "string" && body.place_id.trim()
    ? body.place_id.trim()
    : null;
  const dataId = normalizeOptionalString(body.data_id);
  const dataCid = normalizeOptionalString(body.data_cid);
  const placeMatchConfidence = body.place_match_confidence;
  const continueWithoutPlace = body.continue_without_place === true;
  const hasProviderIdentity = Boolean(placeId || dataId || dataCid);
  const provider = body.provider == null
    ? (hasProviderIdentity ? "serpapi" : null)
    : body.provider;
  const manualEntry = typeof body.manual_entry === "boolean"
    ? body.manual_entry
    : continueWithoutPlace;
  const alternateNames = parseAlternateNames(body.alternate_names);
  const address = normalizeOptionalString(body.address) ?? "";
  const mapsUrl = normalizeOptionalString(body.maps_url) ?? "";
  const facebookUrl = normalizeOptionalString(body.facebook_url) ?? "";
  const objective = typeof body.objective === "string" ? body.objective.trim() : "";
  const parentJobId = typeof body.parent_job_id === "string" && body.parent_job_id
    ? body.parent_job_id
    : null;
  const userRole = typeof body.user_role === "string" && body.user_role
    ? body.user_role
    : null;
  const intent = typeof body.intent === "string" && TEMPLATE_KEYS.has(body.intent)
    ? (body.intent as TemplateKey)
    : null;

  if (!businessName) return { ok: false, error: "business_name is required" };
  if (market !== "HK" && market !== "TW") return { ok: false, error: "market must be HK or TW" };
  if (!industry || !district || industry.length > MAX_MARKET_LABEL || district.length > MAX_MARKET_LABEL) {
    return { ok: false, error: "industry and district are required" };
  }
  if (!LOCALES.has(locale)) return { ok: false, error: "locale is invalid" };
  if (!OBJECTIVES.has(objective)) return { ok: false, error: "objective is invalid" };
  const confidenceValid = placeMatchConfidence === "high" ||
    placeMatchConfidence === "medium" ||
    placeMatchConfidence === "low";
  const evidenceValid =
    isOptionalLimitedString(body.place_id, 256) &&
    isOptionalLimitedString(body.data_id, 256) &&
    isOptionalLimitedString(body.data_cid, 256) &&
    isOptionalLimitedString(body.address, 500) &&
    alternateNames.valid &&
    isOptionalHttpUrl(body.maps_url) &&
    isOptionalHttpUrl(body.facebook_url);
  const providerSelectionValid =
    provider === "serpapi" && hasProviderIdentity && confidenceValid && !manualEntry;
  const manualSelectionValid =
    provider == null && !hasProviderIdentity && placeMatchConfidence == null && manualEntry;
  const manualFlagConsistent = typeof body.manual_entry !== "boolean" || manualEntry === continueWithoutPlace;
  if (!evidenceValid || !manualFlagConsistent || (!providerSelectionValid && !manualSelectionValid)) {
    return { ok: false, error: "confirm a SerpApi business or use manual entry" };
  }
  if (parentJobId && !UUID_RE.test(parentJobId)) return { ok: false, error: "parent_job_id is invalid" };
  if (!website.ok) return { ok: false, error: "website_url is invalid" };
  // F-13: optional so older tabs keep working; when sent it must be the
  // client's random per-submission token, never free text.
  const submissionKey = body.submission_key;
  if (submissionKey != null && (typeof submissionKey !== "string" || !SUBMISSION_KEY_RE.test(submissionKey))) {
    return { ok: false, error: "submission_key is invalid" };
  }

  // Consent is checked last so every existing error string keeps its precedence
  // -- and so a consent-less POST is still rejected before any database work.
  // The two 400 branches return the bare shape the existing exact-equality
  // assertions expect; only the stale branch carries a status.
  const consent = parseScanConsent(body, locale as ScanLocale);
  if (!consent.ok) {
    return consent.status === 409 ? { ok: false, error: consent.error, status: 409 } : { ok: false, error: consent.error };
  }

  return {
    ok: true,
    consent: consent.consent,
    ...(typeof submissionKey === "string" ? { submissionKey } : {}),
    input: {
      businessName,
      instagramHandle,
      instagramMatchProvenance,
      websiteUrl,
      industry,
      district,
      locale: locale as ScanLocale,
      market,
      objective: objective as ScanObjective,
      placeId,
      dataId,
      dataCid,
      placeMatchConfidence: confidenceValid ? (placeMatchConfidence as PlaceMatchConfidence) : null,
      provider: provider === "serpapi" ? "serpapi" : null,
      manualEntry,
      alternateNames: alternateNames.names,
      address,
      mapsUrl,
      facebookUrl,
      parentJobId,
      userRole,
      intent,
    },
  };
}

/**
 * Server-side attribution. Never derived from a client request body. Either
 * key is written only when present, so a queued scan from the public funnel
 * inserts exactly upstream's row (audit_jobs.location_id arrives with the
 * Phase 2 workspace-layer migration).
 */
export interface ScanJobAttribution {
  workspaceId?: string | null;
  locationId?: string | null;
  instagramInput?: { revision: number; state: CurrentInstagram["state"]; identityChanged: boolean };
}

/** The `audit_jobs` row upstream inserts, plus optional server-side attribution. */
export function buildScanJobInsert(input: ScanStartInput, attribution: ScanJobAttribution = {}) {
  const inputSnapshot = {
    version: 2,
    locale: input.locale,
    market: input.market,
    businessName: input.businessName,
    provider: input.provider,
    manualEntry: input.manualEntry,
    placeId: input.placeId,
    dataId: input.dataId,
    dataCid: input.dataCid,
    placeMatchConfidence: input.placeMatchConfidence,
    continueWithoutPlace: input.manualEntry,
    alternateNames: input.alternateNames,
    address: input.address,
    mapsUrl: input.mapsUrl,
    facebookUrl: input.facebookUrl,
    websiteUrl: input.websiteUrl,
    instagramHandle: input.instagramHandle,
    instagramMatchProvenance: input.instagramMatchProvenance,
    ...(attribution.instagramInput ? {
      instagramInputRevision: attribution.instagramInput.revision,
      instagramInputState: attribution.instagramInput.state,
      instagramIdentityChanged: attribution.instagramInput.identityChanged,
    } : {}),
    industry: input.industry,
    district: input.district,
    objective: input.objective,
    intent: input.intent,
  };

  return {
    business_name: input.businessName,
    ig_handle: input.instagramHandle || null,
    website_url: input.websiteUrl || null,
    industry: input.industry,
    district: input.district,
    user_role: input.userRole,
    status: "queued",
    share_slug: randomBytes(18).toString("base64url"),
    region: input.market.toLowerCase(),
    business_objective: input.objective,
    input_snapshot: inputSnapshot,
    place_id: input.placeId,
    place_match_confidence: input.placeId ? input.placeMatchConfidence : null,
    parent_job_id: input.parentJobId,
    ...(attribution.workspaceId ? { workspace_id: attribution.workspaceId } : {}),
    ...(attribution.locationId ? { location_id: attribution.locationId } : {}),
  };
}

/**
 * The consent row's `job_id` is supplied by the repository inside the
 * transaction. Consent is deliberately NOT part of `input_snapshot`: that
 * envelope is merchant identity, replayed by scanInputFromSnapshot on a rescan,
 * and a rescan records its own fresh consent instead.
 */
export function buildScanConsentInsert(consent: ScanConsentRecord) {
  return {
    consent_type: SCAN_CONSENT_TYPE,
    granted: consent.granted,
    policy_version: consent.policyVersion,
    locale: consent.locale,
  };
}

export type ScanJobInsertResult =
 | { ok: true; jobId: string; startedEvent: ScanEvent; replayed?: true }
 | { ok: false; error: unknown };

/**
 * F-13: what a submission key is bound to. A replay must carry the same
 * merchant identity, consent and attribution, or it is a different scan.
 */
export function scanSubmissionFingerprint(input: ScanStartInput, consent: ScanConsentRecord, attribution: ScanJobAttribution = {}): string {
 return createHash("sha256").update(JSON.stringify({
  input,
  consent: { granted: consent.granted, policyVersion: consent.policyVersion },
  workspaceId: attribution.workspaceId ?? null,
  locationId: attribution.locationId ?? null,
 })).digest("hex");
}

export async function insertScanJob(
 input: ScanStartInput,
 consent: ScanConsentRecord,
 analytics: { anonymousSessionId: string; submissionKey?: string | null },
 attribution: ScanJobAttribution = {},
 repository: JobsRepository = jobsRepository,
): Promise<ScanJobInsertResult> {
 // Validated before the transaction opens, so a malformed event is refused
 // here instead of rolling back a scan that was otherwise fine.
 let startedEvent: ScanEvent;
 try { startedEvent = scanStartedEvent(input.market, input.locale); }
 catch { return { ok: false, error: new Error("scan_event_invalid") }; }
 try {
  // A rolled-back transaction is indistinguishable from any other persistence
  // failure at this boundary, by design.
  const submission = analytics.submissionKey
   ? { key: analytics.submissionKey, fingerprint: scanSubmissionFingerprint(input, consent, attribution) }
   : null;
  const row = await repository.insert(
   buildScanJobInsert(input, attribution),
   buildScanConsentInsert(consent),
   { anonymousSessionId: analytics.anonymousSessionId, event: startedEvent },
   ...(submission ? [submission] : []),
  );
  return row.replayed ? { ok: true, jobId: row.id, startedEvent, replayed: true } : { ok: true, jobId: row.id, startedEvent };
 } catch (error) {
  // A budget refusal is an answer, not a persistence failure: the caller maps it.
  // So is a key reused for a different scan (F-13).
  if (error instanceof ScanBudgetRefusal || error instanceof ScanSubmissionConflict) return { ok: false, error };
  return { ok: false, error: new Error("scan_persistence_unavailable") };
 }
}
