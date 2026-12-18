import { randomUUID } from "node:crypto";
import { PILOT_AI_BRANCH, PILOT_AI_MAX_ATTEMPTS } from "@/lib/studio/pilot-ai";

export const PILOT_AI_SESSION_MAX_WINDOW_MS = 20 * 60 * 1000;
export const PILOT_AI_SESSION_RESTORE_RESERVE_MS = 90 * 1000;
export const PILOT_AI_SESSION_MAX_JOURNAL_DEPLOYMENTS = 10;

export interface PilotAiSessionApproval {
  version: 1;
  operatorCode: string;
  workspaceId: string;
  locationSlug: string;
  commitSha: string;
  branch: typeof PILOT_AI_BRANCH;
  projectId: string;
  teamId: string;
  sourceDeploymentId: string;
  alias: string;
  budgetId: string;
  maxAdditionalReservations: number;
  approvedAt: string;
  windowStart: string;
  windowEnd: string;
}

export interface PilotAiDeployment {
  id: string;
  url: string;
  state: "QUEUED" | "BUILDING" | "READY" | "ERROR" | "CANCELED" | "REMOVED" | string;
  environment: "preview" | "production" | "development" | "other";
  commitSha: string | null;
  branch: string | null;
  projectId: string;
  sessionId?: string;
  name?: string;
  gitSource?: PilotAiGitSource;
}

export interface PilotAiGitSource {
  type: "github";
  repoId: string;
  ref: string;
  sha: string;
}

export interface PilotAiJournalDeployment {
  id: string;
  url: string;
}

export interface PilotAiSessionJournal {
  version: 1;
  sessionId: string;
  operatorCode: string;
  workspaceId: string;
  locationSlug: string;
  commitSha: string;
  branch: typeof PILOT_AI_BRANCH;
  projectId: string;
  teamId: string;
  alias: string;
  sourceDeploymentId: string;
  budgetId: string;
  temporaryDeployments: PilotAiJournalDeployment[];
  status: "prepared" | "active" | "restored" | "restore_failed";
  createdAt: string;
  updatedAt: string;
}

export type PilotAiSessionReason =
  | "invalid_approval"
  | "window_not_started"
  | "window_too_late"
  | "precondition_controls_invalid"
  | "precondition_deployment_invalid"
  | "precondition_not_ss_protected"
  | "precondition_alias_mismatch"
  | "budget_blocked"
  | "budget_insufficient"
  | "owner_configuration_invalid"
  | "workspace_not_allowed"
  | "owner_budget_unavailable"
  | "owner_allowance_insufficient"
  | "activation_owner_policy_changed"
  | "activation_owner_allowance_changed"
  | "session_cap_unavailable"
  | "session_configuration_failed"
  | "unpaused_state_invalid"
  | "redeploy_failed"
  | "build_not_ready"
  | "window_elapsed_during_build"
  | "window_elapsed_during_activation"
  | "activation_alias_failed"
  | "activation_not_ss_protected"
  | "activation_controls_changed"
  | "activation_budget_changed"
  | "window_deadline_reached"
  | "operator_interrupted"
  | "operator_or_provider_failure"
  | "restore_failed"
  | "journal_unavailable"
  | "unexpected_error";

export interface PilotAiSessionControls {
  /** True only when the reservation transaction enforces the per-session limit. */
  supportsAtomicReservationCap: boolean;
  now(): Date;
  sleep?(ms: number): Promise<void>;
  log?(event: Record<string, unknown>): void;
  getBranchControls(): Promise<PilotAiSessionBranchControls>;
  setReservationSession(sessionId: string, maxReservations: number): Promise<void>;
  setAiPause(paused: boolean): Promise<void>;
  getDeployment(reference: string): Promise<PilotAiDeployment>;
  /** Create a fresh Preview deployment from the exact source commit so current branch controls apply. */
  redeploy(sourceDeploymentId: string, sessionId: string): Promise<PilotAiDeployment>;
  listSessionDeployments(sessionId: string): Promise<PilotAiDeployment[]>;
  waitForDeployment(id: string, deadline: Date): Promise<PilotAiDeployment>;
  getAlias(alias: string): Promise<{ deploymentId: string }>;
  setAlias(alias: string, deploymentId: string): Promise<void>;
  probeProtected(alias: string): Promise<boolean>;
  probeTemporaryRetired(deployment: PilotAiJournalDeployment): Promise<boolean>;
  getBudget(bucketKey: string, workspaceId: string): Promise<PilotAiSessionBudget>;
  removeDeployment(id: string): Promise<void>;
  awaitOperatorTurn(input: { alias: string; deadline: Date }): Promise<"completed" | "deadline" | "interrupted">;
  writeJournal?(journal: PilotAiSessionJournal): Promise<void>;
}

export interface PilotAiSessionBudget {
  count: number;
  nextSlot: number | null;
  blocked: boolean;
  ownerReservations?: number;
}

export interface PilotAiSessionOwnerAllowance {
  reservationsUsed: number;
  allowance: number;
  remaining: number;
}

export interface PilotAiSessionBranchControls {
  ai: string | undefined;
  mail: string | undefined;
  scans: string | undefined;
  sessionId: string | undefined;
  sessionMaxReservations: string | undefined;
  /** Non-secret operator read-back. Absent when talking to an older adapter. */
  budgetId?: string;
  model?: string;
  baseUrl?: string;
  keySlot?: string;
  primaryKeyPresent?: boolean;
  standbyKeyPresent?: boolean;
  ownerMaxReservations?: string;
  workspaceIds?: string;
}

export interface PilotAiSessionResult {
  ok: boolean;
  outcome: "dry_run" | "completed" | "blocked" | "restored_after_failure" | "restore_failed";
  reason?: PilotAiSessionReason;
  alias: string;
  sourceDeploymentId: string;
  sessionDeploymentId?: string;
  restoredDeploymentId?: string;
  restoreVerified: boolean;
  temporaryDeploymentsRemoved: string[];
  atomicReservationCapAvailable: boolean;
  budgetBefore?: PilotAiSessionBudget;
  ownerAllowanceBefore?: PilotAiSessionOwnerAllowance;
  reservationsRemainingBefore?: number;
}

export interface PilotAiSessionRestorePlan {
  operatorCode: string;
  sessionId: string;
  projectId: string;
  teamId: string;
  commitSha: string;
  branch: typeof PILOT_AI_BRANCH;
  alias: string;
  sourceDeploymentId: string;
  temporaryDeployments: PilotAiJournalDeployment[];
}

export interface PilotAiSessionRestoreResult {
  restoreVerified: boolean;
  restoredDeploymentId: string;
  removed: string[];
  failedRemovals: string[];
  temporaryDeployments: PilotAiJournalDeployment[];
  controlPaused: boolean;
  aliasRestored: boolean;
  protected: boolean;
  sourceReady: boolean;
  discoveryVerified: boolean;
  retirementVerified: boolean;
}

export interface PilotAiSessionPinnedScope {
  alias: string;
  projectId: string;
  teamId: string;
  budgetId: string;
}

export type PilotAiJournalRestoreResult =
  | {
    ok: true;
    outcome: "restored";
    restore: PilotAiSessionRestoreResult;
    journal: PilotAiSessionJournal;
  }
  | {
    ok: false;
    outcome: "restore_failed";
    reason: "restore_failed";
    restore: PilotAiSessionRestoreResult;
    journal: PilotAiSessionJournal;
  }
  | {
    ok: false;
    outcome: "blocked";
    reason: "journal_scope_mismatch";
    restoreVerified: false;
  }
  | {
    ok: false;
    outcome: "invalid_journal";
    reason: "invalid_journal";
    restoreVerified: false;
  };

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SHA40_RE = /^[0-9a-f]{40}$/;
const DEPLOYMENT_RE = /^dpl_[a-zA-Z0-9_-]{3,200}$/;
const PROJECT_RE = /^prj_[a-zA-Z0-9_-]{3,200}$/;
const TEAM_RE = /^team_[a-zA-Z0-9_-]{3,200}$/;
const ALIAS_RE = /^smeassistant-[a-z0-9-]+\.vercel\.app$/;
const BUDGET_RE = /^[a-z0-9_-]{1,80}$/i;
const OPERATOR_RE = /^[a-zA-Z0-9_.:-]{3,100}$/;
const LOCATION_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const DEPLOYMENT_HOST_RE = /^[a-z0-9-]+\.vercel\.app$/i;
const BUCKET_PREFIX = "studio-preview-ai:";

export function encodePilotAiControl(paused: boolean): "true" | "" {
  return paused ? "true" : "";
}

export function readPilotAiControl(raw: string | undefined): "paused" | "off" | "invalid" {
  if (raw === undefined || raw === "") return "off";
  return raw === "true" ? "paused" : "invalid";
}

function canonicalIso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function validCoordinatedUtc(value: unknown, floor: string): string {
  if (!canonicalIso(value)) return floor;
  const candidate = Date.parse(value);
  const minimum = Date.parse(floor);
  return Number.isFinite(candidate) && candidate >= minimum ? value : floor;
}

function validDeploymentUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 300) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && url.port === ""
      && url.pathname === "/" && !url.search && !url.hash && DEPLOYMENT_HOST_RE.test(url.hostname);
  } catch {
    return false;
  }
}

function validProjectId(value: unknown): value is string {
  return typeof value === "string" && PROJECT_RE.test(value);
}

function validTeamId(value: unknown): value is string {
  return typeof value === "string" && TEAM_RE.test(value);
}

function validDeploymentId(value: unknown): value is string {
  return typeof value === "string" && DEPLOYMENT_RE.test(value);
}

function validSessionId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function validPinnedJournalFields(record: Record<string, unknown>): boolean {
  return record.version === 1
    && typeof record.operatorCode === "string" && OPERATOR_RE.test(record.operatorCode)
    && typeof record.workspaceId === "string" && UUID_RE.test(record.workspaceId)
    && typeof record.locationSlug === "string" && LOCATION_RE.test(record.locationSlug)
    && typeof record.commitSha === "string" && SHA40_RE.test(record.commitSha)
    && record.branch === PILOT_AI_BRANCH
    && validProjectId(record.projectId)
    && validTeamId(record.teamId)
    && typeof record.alias === "string" && ALIAS_RE.test(record.alias)
    && validDeploymentId(record.sourceDeploymentId)
    && typeof record.budgetId === "string" && BUDGET_RE.test(record.budgetId);
}

export function parsePilotAiSessionApproval(value: unknown):
  | { ok: true; value: PilotAiSessionApproval }
  | { ok: false; reason: "invalid_approval" } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "invalid_approval" };
  const record = value as Record<string, unknown>;
  const allowed = [
    "version", "operatorCode", "workspaceId", "locationSlug", "commitSha", "branch", "projectId", "teamId",
    "sourceDeploymentId", "alias", "budgetId", "maxAdditionalReservations", "approvedAt", "windowStart", "windowEnd",
  ];
  if (Object.keys(record).some(key => !allowed.includes(key))) return { ok: false, reason: "invalid_approval" };
  if (!validPinnedJournalFields(record)
      || !Number.isInteger(record.maxAdditionalReservations)
      || (record.maxAdditionalReservations as number) < 1 || (record.maxAdditionalReservations as number) > 3
      || !canonicalIso(record.approvedAt) || !canonicalIso(record.windowStart) || !canonicalIso(record.windowEnd)) {
    return { ok: false, reason: "invalid_approval" };
  }
  const approved = Date.parse(record.approvedAt);
  const start = Date.parse(record.windowStart);
  const end = Date.parse(record.windowEnd);
  if (approved > start || start >= end || end - start > PILOT_AI_SESSION_MAX_WINDOW_MS) {
    return { ok: false, reason: "invalid_approval" };
  }
  return { ok: true, value: record as unknown as PilotAiSessionApproval };
}

export function parsePilotAiSessionJournal(value: unknown):
  | { ok: true; value: PilotAiSessionJournal }
  | { ok: false; reason: "invalid_journal" } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "invalid_journal" };
  const record = value as Record<string, unknown>;
  const allowed = [
    "version", "sessionId", "operatorCode", "workspaceId", "locationSlug", "commitSha", "branch", "projectId",
    "teamId", "alias", "sourceDeploymentId", "budgetId", "temporaryDeployments", "status", "createdAt", "updatedAt",
  ];
  if (Object.keys(record).some(key => !allowed.includes(key))) return { ok: false, reason: "invalid_journal" };
  if (!validPinnedJournalFields(record)
      || typeof record.sessionId !== "string" || !UUID_RE.test(record.sessionId)
      || !["prepared", "active", "restored", "restore_failed"].includes(String(record.status))
      || !canonicalIso(record.createdAt) || !canonicalIso(record.updatedAt)
      || Date.parse(record.updatedAt) < Date.parse(record.createdAt)
      || !Array.isArray(record.temporaryDeployments)
      || record.temporaryDeployments.length > PILOT_AI_SESSION_MAX_JOURNAL_DEPLOYMENTS) {
    return { ok: false, reason: "invalid_journal" };
  }
  const seen = new Set<string>();
  for (const item of record.temporaryDeployments) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, reason: "invalid_journal" };
    const deployment = item as Record<string, unknown>;
    if (Object.keys(deployment).some(key => key !== "id" && key !== "url")) return { ok: false, reason: "invalid_journal" };
    if (!validDeploymentId(deployment.id) || deployment.id === record.sourceDeploymentId
        || !validDeploymentUrl(deployment.url) || seen.has(deployment.id)) {
      return { ok: false, reason: "invalid_journal" };
    }
    seen.add(deployment.id);
  }
  return { ok: true, value: record as unknown as PilotAiSessionJournal };
}

class SessionStop extends Error {
  constructor(readonly code: PilotAiSessionReason) { super(code); }
}

function stop(code: PilotAiSessionReason): never {
  throw new SessionStop(code);
}

function report(deps: Pick<PilotAiSessionControls, "log">, event: Record<string, unknown>): void {
  try { deps.log?.(event); } catch { /* logging must never change controls */ }
}

function hasDeploymentIdentity(
  deployment: PilotAiDeployment,
  expected: Pick<PilotAiSessionApproval, "projectId" | "commitSha" | "branch">,
): boolean {
  return validDeploymentId(deployment.id)
    && validDeploymentUrl(deployment.url)
    && validProjectId(deployment.projectId)
    && deployment.projectId === expected.projectId
    && deployment.environment === "preview"
    && deployment.commitSha === expected.commitSha
    && deployment.branch === expected.branch;
}

function isReadyDeployment(
  deployment: PilotAiDeployment,
  expected: Pick<PilotAiSessionApproval, "projectId" | "commitSha" | "branch">,
): boolean {
  return deployment.state === "READY" && hasDeploymentIdentity(deployment, expected);
}

function matchesSessionDeployment(
  deployment: PilotAiDeployment,
  sessionId: string,
  expected: Pick<PilotAiSessionApproval, "projectId" | "commitSha" | "branch" | "sourceDeploymentId">,
): boolean {
  return hasDeploymentIdentity(deployment, expected)
    && deployment.id !== expected.sourceDeploymentId
    && deployment.sessionId === sessionId;
}

function isPausedControls(controls: {
  ai: string | undefined;
  mail: string | undefined;
  scans: string | undefined;
}): boolean {
  return controls.ai === "true" && controls.mail === "true" && controls.scans === "true";
}

function matchesApprovedSessionControls(
  controls: PilotAiSessionBranchControls,
  sessionId: string,
  maxReservations: number,
): boolean {
  return readPilotAiControl(controls.ai) === "off"
    && controls.mail === "true"
    && controls.scans === "true"
    && controls.sessionId === sessionId
    && controls.sessionMaxReservations === String(maxReservations);
}

interface PilotAiOwnerPolicy {
  budgetId: string;
  maxReservations: number;
  workspaceIds: readonly string[];
}

function resolveOwnerPolicy(
  controls: PilotAiSessionBranchControls,
  approval: PilotAiSessionApproval,
): PilotAiOwnerPolicy | null {
  const rawMaximum = (controls.ownerMaxReservations ?? "").trim();
  const maxReservations = Number(rawMaximum);
  if (!/^[1-9]\d?$/.test(rawMaximum) || !Number.isSafeInteger(maxReservations)
      || maxReservations < 1 || maxReservations > PILOT_AI_MAX_ATTEMPTS
      || controls.budgetId !== approval.budgetId) {
    return null;
  }
  const rawWorkspaces = controls.workspaceIds;
  if (!rawWorkspaces) return null;
  const workspaceIds = rawWorkspaces.split(",").map(value => value.trim().toLowerCase());
  if (!workspaceIds.length || workspaceIds.some(value => !UUID_RE.test(value))) return null;
  return { budgetId: approval.budgetId, maxReservations, workspaceIds: [...new Set(workspaceIds)] };
}

function sameOwnerPolicy(
  policy: PilotAiOwnerPolicy,
  controls: PilotAiSessionBranchControls,
  approval: PilotAiSessionApproval,
): boolean {
  const current = resolveOwnerPolicy(controls, approval);
  return !!current && current.budgetId === policy.budgetId
    && current.maxReservations === policy.maxReservations
    && current.workspaceIds.length === policy.workspaceIds.length
    && current.workspaceIds.every(workspaceId => policy.workspaceIds.includes(workspaceId));
}

async function tryTwice<T>(run: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  for (let index = 0; index < 2; index += 1) {
    try { return { ok: true, value: await run() }; } catch { /* retry bounded operation */ }
  }
  return { ok: false };
}

function journalDeployment(deployment: { id: string; url: string }): PilotAiJournalDeployment {
  return { id: deployment.id, url: deployment.url };
}

function mergeJournalDeployments(
  ...groups: readonly (readonly PilotAiJournalDeployment[])[]
): PilotAiJournalDeployment[] {
  const merged = new Map<string, PilotAiJournalDeployment>();
  for (const group of groups) {
    for (const deployment of group) {
      if (validDeploymentId(deployment.id) && validDeploymentUrl(deployment.url) && !merged.has(deployment.id)) {
        merged.set(deployment.id, journalDeployment(deployment));
      }
    }
  }
  return [...merged.values()];
}

function currentIso(deps: Pick<PilotAiSessionControls, "now">, floor?: string): string {
  let current: string;
  try {
    const value = deps.now();
    current = Number.isFinite(value.getTime()) ? value.toISOString() : (floor ?? "1970-01-01T00:00:00.000Z");
  } catch {
    current = floor ?? "1970-01-01T00:00:00.000Z";
  }
  return floor ? validCoordinatedUtc(current, floor) : current;
}

/**
 * Idempotent restoration for both live cleanup and journal recovery.
 * It never requires an active approval window and never invokes a model turn.
 */
export async function restorePilotAiSession(
  plan: PilotAiSessionRestorePlan,
  deps: Pick<PilotAiSessionControls,
    "getDeployment" | "listSessionDeployments" | "setAiPause" | "getBranchControls" | "setAlias" | "getAlias"
    | "removeDeployment" | "probeProtected" | "probeTemporaryRetired" | "sleep" | "log">,
): Promise<PilotAiSessionRestoreResult> {
  const expected = {
    projectId: plan.projectId,
    commitSha: plan.commitSha,
    branch: plan.branch,
    sourceDeploymentId: plan.sourceDeploymentId,
  };
  const known = new Map<string, PilotAiJournalDeployment>();
  let unexpectedIdentity = false;
  for (const candidate of plan.temporaryDeployments.slice(0, PILOT_AI_SESSION_MAX_JOURNAL_DEPLOYMENTS)) {
    if (!validDeploymentId(candidate.id) || !validDeploymentUrl(candidate.url)
        || candidate.id === plan.sourceDeploymentId || known.has(candidate.id)) {
      unexpectedIdentity = true;
      continue;
    }
    known.set(candidate.id, journalDeployment(candidate));
  }

  // Pause first, then move the alias back to the originally verified paused source.
  let controlPaused = false;
  for (let cycle = 0; cycle < 2 && !controlPaused; cycle += 1) {
    try { await deps.setAiPause(true); } catch { /* verify below and retry */ }
    try {
      controlPaused = isPausedControls(await deps.getBranchControls());
    } catch { /* verify below and retry */ }
  }

  let sourceValidIdentity = false;
  let sourceReady = false;
  const sourceLookup = await tryTwice(() => deps.getDeployment(plan.sourceDeploymentId));
  if (sourceLookup.ok && sourceLookup.value.id === plan.sourceDeploymentId
      && hasDeploymentIdentity(sourceLookup.value, expected)) {
    sourceValidIdentity = true;
    sourceReady = isReadyDeployment(sourceLookup.value, expected);
  }

  let aliasRestored = false;
  if (sourceValidIdentity) {
    for (let cycle = 0; cycle < 2 && !aliasRestored; cycle += 1) {
      try {
        const current = await deps.getAlias(plan.alias);
        if (current.deploymentId === plan.sourceDeploymentId) {
          aliasRestored = true;
          break;
        }
      } catch { /* repair below */ }
      try { await deps.setAlias(plan.alias, plan.sourceDeploymentId); } catch { continue; }
      try {
        aliasRestored = (await deps.getAlias(plan.alias)).deploymentId === plan.sourceDeploymentId;
      } catch { /* retry */ }
    }
  }

  const candidates = new Map<string, PilotAiDeployment>();
  for (const stored of known.values()) {
    const lookup = await tryTwice(() => deps.getDeployment(stored.id));
    if (!lookup.ok) continue; // It may already be gone; retirement is checked below.
    if (matchesSessionDeployment(lookup.value, plan.sessionId, expected)
        && lookup.value.url === stored.url) {
      candidates.set(lookup.value.id, lookup.value);
    } else {
      unexpectedIdentity = true;
    }
  }

  let discoveryVerified = false;
  try {
    const discovered = await deps.listSessionDeployments(plan.sessionId);
    if (!Array.isArray(discovered) || discovered.length > PILOT_AI_SESSION_MAX_JOURNAL_DEPLOYMENTS) {
      unexpectedIdentity = true;
    } else {
      discoveryVerified = true;
      for (const deployment of discovered) {
        if (!matchesSessionDeployment(deployment, plan.sessionId, expected)) {
          unexpectedIdentity = true;
          discoveryVerified = false;
          continue;
        }
        const stored = known.get(deployment.id);
        if (stored && stored.url !== deployment.url) {
          unexpectedIdentity = true;
          discoveryVerified = false;
          continue;
        }
        candidates.set(deployment.id, deployment);
      }
    }
  } catch {
    discoveryVerified = false;
  }

  const removed: string[] = [];
  const failedRemovals = new Set<string>();
  const retired = new Set<string>();
  for (const deployment of candidates.values()) {
    let removalConfirmed = false;
    for (let cycle = 0; cycle < 2 && !removalConfirmed; cycle += 1) {
      try {
        await deps.removeDeployment(deployment.id);
        removalConfirmed = true;
      } catch { /* verify retirement below */ }
    }
    for (let probe = 0; probe < 3 && !retired.has(deployment.id); probe += 1) {
      if (probe > 0) await deps.sleep?.(250 * probe);
      try {
        if (await deps.probeTemporaryRetired(journalDeployment(deployment))) retired.add(deployment.id);
      } catch { /* probe again */ }
    }
    if (retired.has(deployment.id)) {
      if (removalConfirmed) removed.push(deployment.id);
    } else {
      failedRemovals.add(deployment.id);
    }
  }

  // A known deployment that is already absent from discovery still needs URL proof.
  for (const stored of known.values()) {
    if (candidates.has(stored.id) || retired.has(stored.id)) continue;
    for (let probe = 0; probe < 2 && !retired.has(stored.id); probe += 1) {
      if (probe > 0) await deps.sleep?.(250);
      try {
        if (await deps.probeTemporaryRetired(stored)) retired.add(stored.id);
      } catch { /* probe again */ }
    }
    if (!retired.has(stored.id)) failedRemovals.add(stored.id);
  }

  try {
    const remaining = await deps.listSessionDeployments(plan.sessionId);
    if (!Array.isArray(remaining) || remaining.length > PILOT_AI_SESSION_MAX_JOURNAL_DEPLOYMENTS) {
      discoveryVerified = false;
    } else if (remaining.length > 0) {
      for (const deployment of remaining) {
        if (!matchesSessionDeployment(deployment, plan.sessionId, expected)) unexpectedIdentity = true;
        failedRemovals.add(validDeploymentId(deployment.id) ? deployment.id : "unknown");
      }
      discoveryVerified = false;
    }
  } catch {
    discoveryVerified = false;
  }

  let protectedPage = false;
  let finalControlsPaused = false;
  let finalAliasRestored = false;
  try { finalControlsPaused = isPausedControls(await deps.getBranchControls()); } catch { /* verified false below */ }
  try { finalAliasRestored = (await deps.getAlias(plan.alias)).deploymentId === plan.sourceDeploymentId; } catch { /* verified false below */ }
  try { protectedPage = await deps.probeProtected(plan.alias); } catch { /* verified false below */ }
  const finalSource = await tryTwice(() => deps.getDeployment(plan.sourceDeploymentId));
  if (!finalSource.ok || finalSource.value.id !== plan.sourceDeploymentId
      || !hasDeploymentIdentity(finalSource.value, expected)) {
    sourceValidIdentity = false;
    sourceReady = false;
  } else {
    sourceReady = isReadyDeployment(finalSource.value, expected);
  }
  controlPaused = finalControlsPaused && controlPaused;
  aliasRestored = finalAliasRestored && aliasRestored;
  const retirementVerified = failedRemovals.size === 0 && [...candidates.keys()].every(id => retired.has(id))
    && [...known.keys()].every(id => retired.has(id));
  const restoreVerified = controlPaused && aliasRestored && protectedPage && sourceValidIdentity && sourceReady
    && discoveryVerified && retirementVerified && !unexpectedIdentity;
  const temporaryDeployments = mergeJournalDeployments(
    [...known.values()],
    [...candidates.values()].map(journalDeployment),
  );
  const result: PilotAiSessionRestoreResult = {
    restoreVerified,
    restoredDeploymentId: plan.sourceDeploymentId,
    removed,
    failedRemovals: [...failedRemovals],
    temporaryDeployments,
    controlPaused,
    aliasRestored,
    protected: protectedPage,
    sourceReady,
    discoveryVerified,
    retirementVerified,
  };
  report(deps, {
    event: restoreVerified ? "session_restore_verified" : "session_restore_failed",
    operatorCode: plan.operatorCode,
    alias: plan.alias,
    sourceDeploymentId: plan.sourceDeploymentId,
    removedCount: removed.length,
    failedRemovalCount: failedRemovals.size,
    controlPaused,
    aliasRestored,
    protected: protectedPage,
    sourceReady,
    discoveryVerified,
    retirementVerified,
    sessionId: plan.sessionId,
  });
  return result;
}

export async function restorePilotAiSessionFromJournal(
  input: unknown,
  deps: Pick<PilotAiSessionControls,
    "now" | "getDeployment" | "listSessionDeployments" | "setAiPause" | "getBranchControls" | "setAlias" | "getAlias"
    | "removeDeployment" | "probeProtected" | "probeTemporaryRetired" | "sleep" | "log">,
  expected?: PilotAiSessionPinnedScope,
): Promise<PilotAiJournalRestoreResult> {
  const parsed = parsePilotAiSessionJournal(input);
  if (!parsed.ok) {
    return { ok: false, outcome: "invalid_journal", reason: "invalid_journal", restoreVerified: false };
  }
  const journal = parsed.value;
  if (expected && (journal.alias !== expected.alias || journal.projectId !== expected.projectId
      || journal.teamId !== expected.teamId || journal.budgetId !== expected.budgetId)) {
    return { ok: false, outcome: "blocked", reason: "journal_scope_mismatch", restoreVerified: false };
  }
  const restore = await restorePilotAiSession({
    operatorCode: journal.operatorCode,
    sessionId: journal.sessionId,
    projectId: journal.projectId,
    teamId: journal.teamId,
    commitSha: journal.commitSha,
    branch: journal.branch,
    alias: journal.alias,
    sourceDeploymentId: journal.sourceDeploymentId,
    temporaryDeployments: journal.temporaryDeployments,
  }, deps);
  const updated: PilotAiSessionJournal = {
    ...journal,
    temporaryDeployments: mergeJournalDeployments(journal.temporaryDeployments, restore.temporaryDeployments),
    status: restore.restoreVerified ? "restored" : "restore_failed",
    updatedAt: currentIso(deps, journal.updatedAt),
  };
  return restore.restoreVerified
    ? { ok: true, outcome: "restored", restore, journal: updated }
    : { ok: false, outcome: "restore_failed", reason: "restore_failed", restore, journal: updated };
}

export async function runPilotAiSession(
  input: unknown,
  deps: PilotAiSessionControls,
  options: { apply?: boolean; sessionId?: string } = {},
): Promise<PilotAiSessionResult> {
  const parsed = parsePilotAiSessionApproval(input);
  const apply = options.apply === true;
  const capAvailable = deps.supportsAtomicReservationCap === true;
  if (!parsed.ok) {
    return {
      ok: false, outcome: "blocked", reason: parsed.reason, alias: "",
      sourceDeploymentId: "", restoreVerified: true, temporaryDeploymentsRemoved: [],
      atomicReservationCapAvailable: capAvailable,
    };
  }
  const approval = parsed.value;
  const sessionId = options.sessionId ?? randomUUID();
  if (!validSessionId(sessionId)) {
    return {
      ok: false, outcome: "blocked", reason: "invalid_approval", alias: approval.alias,
      sourceDeploymentId: approval.sourceDeploymentId, restoreVerified: true, temporaryDeploymentsRemoved: [],
      atomicReservationCapAvailable: capAvailable,
    };
  }
  const bucketKey = `${BUCKET_PREFIX}${approval.budgetId}`;
  const baseResult = {
    alias: approval.alias,
    sourceDeploymentId: approval.sourceDeploymentId,
    restoreVerified: true,
    temporaryDeploymentsRemoved: [] as string[],
    atomicReservationCapAvailable: capAvailable,
  };
  let now: Date;
  try { now = deps.now(); } catch { now = new Date(Number.NaN); }
  if (!Number.isFinite(now.getTime())) {
    return { ...baseResult, ok: false, outcome: "blocked", reason: "unexpected_error", restoreVerified: false };
  }
  const nowMs = now.getTime();
  const start = Date.parse(approval.windowStart);
  const end = Date.parse(approval.windowEnd);
  const turnDeadline = new Date(end - PILOT_AI_SESSION_RESTORE_RESERVE_MS);
  if (nowMs < start) return { ...baseResult, ok: false, outcome: "blocked", reason: "window_not_started" };
  if (nowMs >= turnDeadline.getTime()) return { ...baseResult, ok: false, outcome: "blocked", reason: "window_too_late" };

  let touched = false;
  let sessionDeploymentId: string | undefined;
  let budgetBefore: PilotAiSessionResult["budgetBefore"];
  let ownerAllowanceBefore: PilotAiSessionResult["ownerAllowanceBefore"];
  let receivedTurnResult = false;
  let primaryFailure: PilotAiSessionReason | null = null;
  let phase: PilotAiSessionReason = "unexpected_error";
  let journalCreatedAt: string | undefined;
  const temporaryDeployments: PilotAiJournalDeployment[] = [];

  const writeJournal = async (
    status: PilotAiSessionJournal["status"],
    deployments: PilotAiJournalDeployment[],
  ): Promise<void> => {
    if (!deps.writeJournal) return;
    const timestamp = currentIso(deps, journalCreatedAt);
    if (!journalCreatedAt) journalCreatedAt = timestamp;
    await deps.writeJournal({
      version: 1,
      sessionId,
      operatorCode: approval.operatorCode,
      workspaceId: approval.workspaceId,
      locationSlug: approval.locationSlug,
      commitSha: approval.commitSha,
      branch: approval.branch,
      projectId: approval.projectId,
      teamId: approval.teamId,
      alias: approval.alias,
      sourceDeploymentId: approval.sourceDeploymentId,
      budgetId: approval.budgetId,
      temporaryDeployments: mergeJournalDeployments(deployments),
      status,
      createdAt: journalCreatedAt,
      updatedAt: timestamp,
    });
  };

  try {
    phase = "precondition_controls_invalid";
    const controls = await deps.getBranchControls();
    if (!isPausedControls(controls)) stop("precondition_controls_invalid");
    const ownerPolicy = resolveOwnerPolicy(controls, approval);
    if (!ownerPolicy) stop("owner_configuration_invalid");
    if (!ownerPolicy.workspaceIds.includes(approval.workspaceId.toLowerCase())) stop("workspace_not_allowed");
    phase = "precondition_deployment_invalid";
    const source = await deps.getDeployment(approval.sourceDeploymentId);
    if (source.id !== approval.sourceDeploymentId || !isReadyDeployment(source, approval)) stop(phase);
    phase = "precondition_not_ss_protected";
    if (!await deps.probeProtected(approval.alias)) stop(phase);
    phase = "precondition_alias_mismatch";
    const currentAlias = await deps.getAlias(approval.alias);
    if (currentAlias.deploymentId !== source.id) stop(phase);
    phase = "budget_blocked";
    const budget = await deps.getBudget(bucketKey, approval.workspaceId);
    budgetBefore = budget;
    if (budget.blocked || !Number.isSafeInteger(budget.count) || budget.count < 0
        || budget.nextSlot === null || budget.nextSlot !== budget.count + 1) stop("budget_blocked");
    const reservationsRemaining = PILOT_AI_MAX_ATTEMPTS - budget.count;
    if (reservationsRemaining < approval.maxAdditionalReservations) stop("budget_insufficient");
    if (typeof budget.ownerReservations !== "number"
        || !Number.isSafeInteger(budget.ownerReservations)
        || budget.ownerReservations < 0 || budget.ownerReservations > PILOT_AI_MAX_ATTEMPTS) {
      stop("owner_budget_unavailable");
    }
    ownerAllowanceBefore = {
      reservationsUsed: budget.ownerReservations,
      allowance: ownerPolicy.maxReservations,
      remaining: Math.max(0, ownerPolicy.maxReservations - budget.ownerReservations),
    };
    if (ownerAllowanceBefore.remaining < approval.maxAdditionalReservations) {
      stop("owner_allowance_insufficient");
    }
    if (!apply) {
      report(deps, {
        event: "session_dry_run_ready", operatorCode: approval.operatorCode, alias: approval.alias,
        sourceDeploymentId: source.id, budgetCount: budget.count, remaining: reservationsRemaining,
        ownerAllowance: ownerAllowanceBefore,
        maxAdditionalReservations: approval.maxAdditionalReservations, turnDeadline: turnDeadline.toISOString(),
        atomicReservationCapAvailable: capAvailable,
      });
      return {
        ...baseResult, ok: true, outcome: "dry_run", budgetBefore, ownerAllowanceBefore,
        reservationsRemainingBefore: reservationsRemaining,
      };
    }

    if (!capAvailable) stop("session_cap_unavailable");
    if (typeof deps.writeJournal !== "function") stop("journal_unavailable");
    phase = "journal_unavailable";
    await writeJournal("prepared", []);
    touched = true;

    phase = "session_configuration_failed";
    await deps.setReservationSession(sessionId, approval.maxAdditionalReservations);
    const configured = await deps.getBranchControls();
    if (!isPausedControls(configured) || configured.sessionId !== sessionId
        || configured.sessionMaxReservations !== String(approval.maxAdditionalReservations)) {
      stop("session_configuration_failed");
    }

    phase = "unpaused_state_invalid";
    await deps.setAiPause(false);
    let unpaused = await deps.getBranchControls();
    for (let attempt = 0; attempt < 15
      && !matchesApprovedSessionControls(unpaused, sessionId, approval.maxAdditionalReservations); attempt += 1) {
      await deps.sleep?.(1000);
      if (deps.now().getTime() >= turnDeadline.getTime()) break;
      unpaused = await deps.getBranchControls();
    }
    if (!matchesApprovedSessionControls(unpaused, sessionId, approval.maxAdditionalReservations)) {
      stop("unpaused_state_invalid");
    }
    if (deps.now().getTime() >= turnDeadline.getTime()) stop("window_elapsed_during_build");

    phase = "redeploy_failed";
    const candidate = await deps.redeploy(source.id, sessionId);
    if (!matchesSessionDeployment(candidate, sessionId, approval)) stop("redeploy_failed");
    sessionDeploymentId = candidate.id;
    temporaryDeployments.push(journalDeployment(candidate));
    phase = "journal_unavailable";
    await writeJournal("active", temporaryDeployments);
    phase = "build_not_ready";
    const ready = await deps.waitForDeployment(candidate.id, turnDeadline);
    if (ready.id !== candidate.id || ready.url !== candidate.url
        || !isReadyDeployment(ready, approval) || !matchesSessionDeployment(ready, sessionId, approval)) {
      stop("build_not_ready");
    }
    if (deps.now().getTime() >= turnDeadline.getTime()) stop("window_elapsed_during_build");

    phase = "activation_alias_failed";
    await deps.setAlias(approval.alias, ready.id);
    if (deps.now().getTime() >= turnDeadline.getTime()) stop("window_elapsed_during_activation");
    phase = "activation_not_ss_protected";
    if (!await deps.probeProtected(approval.alias)) stop("activation_not_ss_protected");
    if (deps.now().getTime() >= turnDeadline.getTime()) stop("window_elapsed_during_activation");
    phase = "activation_alias_failed";
    if ((await deps.getAlias(approval.alias)).deploymentId !== ready.id) stop("activation_alias_failed");
    if (deps.now().getTime() >= turnDeadline.getTime()) stop("window_elapsed_during_activation");
    phase = "activation_controls_changed";
    const activeControls = await deps.getBranchControls();
    if (!matchesApprovedSessionControls(activeControls, sessionId, approval.maxAdditionalReservations)) {
      stop("activation_controls_changed");
    }
    if (!sameOwnerPolicy(ownerPolicy, activeControls, approval)) stop("activation_owner_policy_changed");
    if (deps.now().getTime() >= turnDeadline.getTime()) stop("window_elapsed_during_activation");
    phase = "activation_budget_changed";
    const activeBudget = await deps.getBudget(bucketKey, approval.workspaceId);
    if (activeBudget.blocked || activeBudget.count !== budget.count || activeBudget.nextSlot !== budget.nextSlot) {
      stop("activation_budget_changed");
    }
    if (typeof activeBudget.ownerReservations !== "number"
        || !Number.isSafeInteger(activeBudget.ownerReservations)
        || activeBudget.ownerReservations !== budget.ownerReservations) {
      stop("activation_owner_allowance_changed");
    }
    if (deps.now().getTime() >= turnDeadline.getTime()) stop("window_elapsed_during_activation");
    report(deps, {
      event: "session_active", operatorCode: approval.operatorCode, alias: approval.alias,
      deploymentId: ready.id, workspaceId: approval.workspaceId, locationSlug: approval.locationSlug,
      budgetCount: budget.count, remaining: reservationsRemaining, ownerAllowance: ownerAllowanceBefore,
      maxAdditionalReservations: approval.maxAdditionalReservations,
      turnDeadline: turnDeadline.toISOString(), sessionId,
    });
    phase = "operator_or_provider_failure";
    const turn = await deps.awaitOperatorTurn({ alias: approval.alias, deadline: turnDeadline });
    if (turn === "deadline") stop("window_deadline_reached");
    if (turn === "interrupted") stop("operator_interrupted");
    if (turn !== "completed") stop("operator_or_provider_failure");
    receivedTurnResult = true;
    phase = "unexpected_error";
  } catch (error) {
    primaryFailure = error instanceof SessionStop ? error.code : phase;
  }

  if (!touched) {
    if (primaryFailure) {
      return {
        ...baseResult, ok: false, outcome: "blocked", reason: primaryFailure,
        ...(budgetBefore ? { budgetBefore } : {}),
        ...(ownerAllowanceBefore ? { ownerAllowanceBefore } : {}),
      };
    }
    return { ...baseResult, ok: false, outcome: "blocked", reason: "unexpected_error" };
  }

  const restored = await restorePilotAiSession({
    operatorCode: approval.operatorCode,
    sessionId,
    projectId: approval.projectId,
    teamId: approval.teamId,
    commitSha: approval.commitSha,
    branch: approval.branch,
    alias: approval.alias,
    sourceDeploymentId: approval.sourceDeploymentId,
    temporaryDeployments,
  }, deps);
  try {
    await writeJournal(restored.restoreVerified ? "restored" : "restore_failed", restored.temporaryDeployments);
  } catch {
    report(deps, { event: "session_journal_update_failed", alias: approval.alias, sourceDeploymentId: approval.sourceDeploymentId });
  }
  const restoredFields = {
    restoredDeploymentId: restored.restoredDeploymentId,
    restoreVerified: restored.restoreVerified,
    temporaryDeploymentsRemoved: restored.removed,
    ...(sessionDeploymentId ? { sessionDeploymentId } : {}),
    ...(budgetBefore ? { budgetBefore } : {}),
    ...(ownerAllowanceBefore ? { ownerAllowanceBefore } : {}),
  };
  if (!restored.restoreVerified) {
    return { ...baseResult, ...restoredFields, ok: false, outcome: "restore_failed", reason: "restore_failed" };
  }
  if (!primaryFailure && receivedTurnResult) {
    return { ...baseResult, ...restoredFields, ok: true, outcome: "completed" };
  }
  return {
    ...baseResult, ...restoredFields, ok: false, outcome: "restored_after_failure",
    reason: primaryFailure ?? "unexpected_error",
  };
}
