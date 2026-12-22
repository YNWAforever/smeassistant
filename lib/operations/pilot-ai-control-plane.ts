import { PILOT_AI_BASE_URL, PILOT_AI_MAX_ATTEMPTS, PILOT_AI_MAX_SESSION_RESERVATIONS, PILOT_AI_MODEL, pilotAiBucketKey, pilotAiBudgetDigest } from "@/lib/studio/pilot-ai";
import { summarizePilotAiHistory, type StoredEvent } from "@/lib/repositories/pilot-ai-ledger";
import { readPilotAiControl, type PilotAiSessionBranchControls, type PilotAiSessionControls, type PilotAiSessionJournal } from "./pilot-ai-session";

export const PILOT_AI_SESSION_STALE_AFTER_MS = 25 * 60 * 1000;

export interface PilotAiControlAlert {
  severity: "warning" | "critical";
  code: string;
  workspaceId?: string;
  sessionId?: string;
  slot?: number;
}

export interface PilotAiControlOwner {
  workspaceId: string;
  reservationsUsed: number;
  allowance: number | null;
  remaining: number | null;
  pendingSettlements: number;
  reportedSettlements: number;
  rejectedSettlements: number;
  unknownSettlements: number;
  missingAttribution: number;
  inputTokens: number;
  outputTokens: number;
  usableOutcomes: number | null;
}

export interface PilotAiControlSession {
  sessionId: string;
  operatorCode: string;
  workspaceId: string;
  status: PilotAiSessionJournal["status"];
  createdAt: string;
  updatedAt: string;
  stale: boolean;
  temporaryDeployments: number;
  reservations: number;
  reportedSettlements: number;
  rejectedSettlements: number;
  unknownSettlements: number;
  pendingSettlements: number;
  missingAttribution: number;
}

export interface PilotAiControlSnapshot {
  version: 1;
  readOnly: true;
  checkedAt: string;
  controls: {
    ai: "paused" | "off" | "invalid" | "missing";
    mail: "paused" | "off" | "invalid" | "missing";
    scans: "paused" | "off" | "invalid" | "missing";
    sessionConfigured: boolean;
    sessionMaxReservations: number | null;
    ownerMaxReservations: number | null;
  };
  provider: {
    model: string | null;
    baseUrl: string | null;
    keySlot: "primary" | "standby" | "invalid";
    credentialPresent: boolean;
    health: "healthy" | "degraded" | "blocked" | "unverified";
    reason: string;
  };
  budget: {
    bucketKey: string;
    digest: string;
    ledgerAvailable: boolean;
    blocked: boolean;
    count: number;
    startingCount: number | null;
    nextSlot: number | null;
    remainingReservations: number | null;
  };
  owners: PilotAiControlOwner[];
  sessions: PilotAiControlSession[];
  alerts: PilotAiControlAlert[];
}

export interface BuildPilotAiControlSnapshotInput {
  now: Date;
  branch: PilotAiSessionBranchControls;
  ledger?: { count: number; events: readonly StoredEvent[] } | null;
  journals?: readonly PilotAiSessionJournal[];
  journalErrors?: number;
  usableOutcomes?: Readonly<Record<string, number>>;
  staleAfterMs?: number;
}

function guard(raw: string | undefined): "paused" | "off" | "invalid" | "missing" {
  if (raw === undefined) return "missing";
  return readPilotAiControl(raw);
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function workspaceList(raw: string | undefined): string[] {
  if (!raw) return [];
  const values = raw.split(",").map(value => value.trim().toLowerCase());
  if (values.some(value => !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value))) return [];
  return [...new Set(values)];
}

function boundedInteger(raw: string | undefined, maximum: number): number | null {
  const value = raw?.trim() ?? "";
  if (!/^[1-9]\d*$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 && number <= maximum ? number : null;
}

function outcomeCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Pure read model. It never calls a provider, mutates a control, or stores a
 * second balance. Allowances and settlements are projections of the same
 * pilot ledger rows enforced by the reservation transaction.
 */
export function buildPilotAiControlSnapshot(input: BuildPilotAiControlSnapshotInput): PilotAiControlSnapshot {
  const checkedAt = input.now.toISOString();
  const branch = input.branch;
  const workspaceIds = workspaceList(branch.workspaceIds);
  const ownerMax = boundedInteger(branch.ownerMaxReservations, PILOT_AI_MAX_ATTEMPTS);
  const sessionMax = boundedInteger(branch.sessionMaxReservations, PILOT_AI_MAX_SESSION_RESERVATIONS);
  const sessionConfigured = typeof branch.sessionId === "string"
    && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(branch.sessionId) && sessionMax !== null;
  const budgetId = (branch.budgetId ?? "").trim();
  const bucketKey = /^[a-z0-9_-]{1,80}$/i.test(budgetId) ? pilotAiBucketKey(budgetId) : "";
  const digest = pilotAiBudgetDigest(bucketKey);
  const keySlotRaw = (branch.keySlot ?? "primary").trim().toLowerCase();
  const keySlot = keySlotRaw === "primary" || keySlotRaw === "standby" ? keySlotRaw : "invalid";
  const credentialPresent = keySlot === "primary" ? branch.primaryKeyPresent === true
    : keySlot === "standby" ? branch.standbyKeyPresent === true : false;
  const model = (branch.model ?? "").trim() || null;
  const baseUrl = (branch.baseUrl ?? "").trim().replace(/\/$/, "") || null;
  const alerts: PilotAiControlAlert[] = [];
  const controls = {
    ai: guard(branch.ai),
    mail: guard(branch.mail),
    scans: guard(branch.scans),
    sessionConfigured,
    sessionMaxReservations: sessionMax,
    ownerMaxReservations: ownerMax,
  };
  if (!bucketKey) alerts.push({ severity: "critical", code: "pilot_budget_invalid" });
  if (ownerMax === null) alerts.push({ severity: "critical", code: "owner_allowance_invalid" });
  if (branch.workspaceIds !== undefined && workspaceIds.length === 0) {
    alerts.push({ severity: "critical", code: "workspace_cohort_invalid" });
  }
  if (!sessionConfigured) alerts.push({ severity: "warning", code: "session_configuration_invalid" });

  let history: ReturnType<typeof summarizePilotAiHistory> | null = null;
  let ledgerAvailable = false;
  if (input.ledger) {
    const baseline = input.ledger.events.find(row => row.event === "pilot.ai_baseline");
    const baselinePayload = baseline ? recordOf(baseline.payload) : null;
    const startingCount = baselinePayload?.starting_count;
    const hasBaseline = !!baselinePayload && baselinePayload.version === 1
      && baselinePayload.budget_digest === digest
      && typeof startingCount === "number" && Number.isSafeInteger(startingCount)
      && startingCount >= 0 && startingCount <= PILOT_AI_MAX_ATTEMPTS;
    history = summarizePilotAiHistory({
      events: [...input.ledger.events],
      digest,
      count: input.ledger.count,
      hasBaseline,
      baselineCount: typeof startingCount === "number" ? startingCount : null,
    });
    ledgerAvailable = true;
  } else {
    alerts.push({ severity: "critical", code: "ledger_unavailable" });
  }

  const counted = history ?? summarizePilotAiHistory({ events: [], digest, count: 0, hasBaseline: false });
  const owners = new Map<string, PilotAiControlOwner>();
  for (const workspaceId of workspaceIds) {
    owners.set(workspaceId, {
      workspaceId, reservationsUsed: 0, allowance: ownerMax, remaining: ownerMax,
      pendingSettlements: 0, reportedSettlements: 0, rejectedSettlements: 0, unknownSettlements: 0,
      missingAttribution: 0, inputTokens: 0, outputTokens: 0, usableOutcomes: null,
    });
  }
  const ownerOf = (workspaceId: string): PilotAiControlOwner => {
    let owner = owners.get(workspaceId);
    if (!owner) {
      owner = {
        workspaceId, reservationsUsed: 0, allowance: null, remaining: null,
        pendingSettlements: 0, reportedSettlements: 0, rejectedSettlements: 0, unknownSettlements: 0,
        missingAttribution: 0, inputTokens: 0, outputTokens: 0, usableOutcomes: null,
      };
      owners.set(workspaceId, owner);
      alerts.push({ severity: "critical", code: "unexpected_workspace_reservation", workspaceId });
    }
    return owner;
  };
  for (const [slot, reservation] of counted.reservations) {
    const owner = ownerOf(reservation.workspaceId);
    owner.reservationsUsed += 1;
    const settlement = counted.settlements.get(slot);
    if (!settlement) {
      owner.pendingSettlements += 1;
      alerts.push({ severity: "warning", code: "pending_settlement", workspaceId: owner.workspaceId, slot });
      continue;
    }
    if (settlement.state === "reported") {
      owner.reportedSettlements += 1;
      owner.inputTokens += settlement.inputTokens ?? 0;
      owner.outputTokens += settlement.outputTokens ?? 0;
      if (!settlement.providerRequestId) {
        owner.missingAttribution += 1;
        alerts.push({ severity: "critical", code: "missing_provider_attribution", workspaceId: owner.workspaceId, slot });
      }
    } else if (settlement.state === "rejected") {
      owner.rejectedSettlements += 1;
    } else {
      owner.unknownSettlements += 1;
      alerts.push({ severity: "critical", code: "unknown_settlement", workspaceId: owner.workspaceId, slot });
    }
  }
  for (const owner of owners.values()) {
    owner.remaining = owner.allowance === null ? null : Math.max(0, owner.allowance - owner.reservationsUsed);
    owner.usableOutcomes = outcomeCount(input.usableOutcomes?.[owner.workspaceId]);
  }

  const staleAfterMs = input.staleAfterMs ?? PILOT_AI_SESSION_STALE_AFTER_MS;
  const sessions = (input.journals ?? []).map((journal): PilotAiControlSession => {
    const reservations = [...counted.reservations.entries()].filter(([, row]) => row.pilotSessionId === journal.sessionId);
    let reportedSettlements = 0;
    let rejectedSettlements = 0;
    let unknownSettlements = 0;
    let pendingSettlements = 0;
    let missingAttribution = 0;
    for (const [slot] of reservations) {
      const settlement = counted.settlements.get(slot);
      if (!settlement) {
        pendingSettlements += 1;
      } else if (settlement.state === "reported") {
        reportedSettlements += 1;
        if (!settlement.providerRequestId) {
          missingAttribution += 1;
          alerts.push({ severity: "critical", code: "missing_provider_attribution", workspaceId: journal.workspaceId, sessionId: journal.sessionId, slot });
        }
      } else if (settlement.state === "rejected") {
        rejectedSettlements += 1;
      } else {
        unknownSettlements += 1;
        alerts.push({ severity: "critical", code: "unknown_settlement", workspaceId: journal.workspaceId, sessionId: journal.sessionId, slot });
      }
    }
    const updated = Date.parse(journal.updatedAt);
    const stale = (journal.status === "prepared" || journal.status === "active")
      && (!Number.isFinite(updated) || input.now.getTime() - updated > staleAfterMs);
    if (stale) alerts.push({ severity: "critical", code: "stale_session", sessionId: journal.sessionId, workspaceId: journal.workspaceId });
    if (journal.status === "restore_failed") alerts.push({ severity: "critical", code: "restore_failed", sessionId: journal.sessionId, workspaceId: journal.workspaceId });
    if (pendingSettlements > 0) alerts.push({ severity: "warning", code: "session_pending_settlement", sessionId: journal.sessionId, workspaceId: journal.workspaceId });
    return {
      sessionId: journal.sessionId, operatorCode: journal.operatorCode, workspaceId: journal.workspaceId,
      status: journal.status, createdAt: journal.createdAt, updatedAt: journal.updatedAt,
      stale, temporaryDeployments: journal.temporaryDeployments.length, reservations: reservations.length,
      reportedSettlements, rejectedSettlements, unknownSettlements, pendingSettlements, missingAttribution,
    };
  });
  if ((input.journalErrors ?? 0) > 0) alerts.push({ severity: "critical", code: "journal_unavailable" });

  if (controls.mail !== "paused") alerts.push({ severity: "warning", code: "mail_pause_not_confirmed" });
  if (controls.scans !== "paused") alerts.push({ severity: "warning", code: "scan_pause_not_confirmed" });
  const activeSessions = sessions.filter(row => row.status === "prepared" || row.status === "active").length;
  if (controls.ai !== "paused" && activeSessions === 0) alerts.push({ severity: "warning", code: "ai_not_paused_without_active_session" });
  if (history?.hold) alerts.push({ severity: "critical", code: "ledger_hold" });
  if (history?.invalid || history?.structuralInvalid) alerts.push({ severity: "critical", code: "ledger_invalid" });
  if (history && !history.settledAll && !history.hold && !history.invalid) alerts.push({ severity: "warning", code: "ledger_not_settled" });
  if (history?.reconciliations.size) alerts.push({ severity: "warning", code: "reconciled_settlements_present" });

  let health: PilotAiControlSnapshot["provider"]["health"] = "unverified";
  let healthReason = "no_terminal_attempt_recorded";
  if (!credentialPresent || keySlot === "invalid" || model !== PILOT_AI_MODEL || baseUrl !== PILOT_AI_BASE_URL) {
    health = "blocked";
    healthReason = !credentialPresent ? "credential_missing"
      : keySlot === "invalid" ? "key_slot_invalid"
      : model !== PILOT_AI_MODEL ? "model_invalid" : "base_url_invalid";
    alerts.push({ severity: "critical", code: "provider_configuration_invalid" });
  } else if (!history || history.hold || history.invalid || history.structuralInvalid || !history.settledAll) {
    health = "degraded";
    healthReason = !history ? "ledger_unavailable"
      : history.hold ? "ledger_hold"
      : history.invalid || history.structuralInvalid ? "ledger_invalid" : "settlement_pending";
  } else if (history.settlements.size > 0) {
    const latestSlot = Math.max(...history.settlements.keys());
    const latest = history.settlements.get(latestSlot)!;
    if (latest.state === "reported") {
      health = "healthy";
      healthReason = "latest_attempt_reported";
    } else if (latest.state === "rejected" && latest.reason === "deadline_before_dispatch") {
      health = "unverified";
      healthReason = "latest_attempt_not_dispatched";
    } else {
      health = "degraded";
      healthReason = `latest_attempt_${latest.state}`;
    }
  }
  if (health !== "healthy") {
    alerts.push({
      severity: health === "blocked" || health === "degraded" ? "critical" : "warning",
      code: `provider_health_${health}`,
    });
  }
  if (activeSessions > 0) {
    alerts.push({ severity: "warning", code: "active_session_restore_required" });
  }

  return {
    version: 1, readOnly: true, checkedAt, controls,
    provider: { model, baseUrl, keySlot, credentialPresent, health, reason: healthReason },
    budget: {
      bucketKey, digest, ledgerAvailable, blocked: !history || history.invalid || history.hold || !history.settledAll || counted.count >= PILOT_AI_MAX_ATTEMPTS,
      count: counted.count, startingCount: counted.baseline?.startingCount ?? null,
      nextSlot: counted.nextSlot, remainingReservations: history ? Math.max(0, PILOT_AI_MAX_ATTEMPTS - counted.count) : null,
    },
    owners: [...owners.values()], sessions, alerts,
  };
}

export interface EmergencyPauseResult {
  ok: boolean;
  aiPaused: boolean;
  mailPaused: boolean;
  scansPaused: boolean;
  writeAttempts: number;
  readAttempts: number;
  reason?: "pause_write_failed" | "pause_readback_failed" | "pause_not_verified";
}

/** Pauses the branch immediately. The existing journal restore command then repairs aliases and temporary deployments. */
export async function emergencyPausePilotAi(
  controls: Pick<PilotAiSessionControls, "setAiPause" | "getBranchControls" | "sleep">,
  options: { writeAttempts?: number; readAttempts?: number; delayMs?: number } = {},
): Promise<EmergencyPauseResult> {
  const writeLimit = Math.max(1, Math.min(3, options.writeAttempts ?? 2));
  const readLimit = Math.max(1, Math.min(20, options.readAttempts ?? 8));
  const delayMs = Math.max(0, Math.min(5000, options.delayMs ?? 500));
  let writeAttempts = 0;
  let writeFailed = false;
  for (let attempt = 0; attempt < writeLimit; attempt += 1) {
    writeAttempts += 1;
    try {
      await controls.setAiPause(true);
      writeFailed = false;
      break;
    } catch {
      writeFailed = true;
    }
  }
  let last: PilotAiSessionBranchControls | null = null;
  let readAttempts = 0;
  for (let attempt = 0; attempt < readLimit; attempt += 1) {
    readAttempts += 1;
    try {
      last = await controls.getBranchControls();
      if (last.ai === "true") {
        return {
          ok: true, aiPaused: true, mailPaused: last.mail === "true", scansPaused: last.scans === "true",
          writeAttempts, readAttempts,
        };
      }
    } catch { /* retry read-back with bounded attempts */ }
    if (attempt + 1 < readLimit && delayMs > 0) await controls.sleep?.(delayMs);
  }
  return {
    ok: false, aiPaused: false, mailPaused: last?.mail === "true", scansPaused: last?.scans === "true",
    writeAttempts, readAttempts,
    reason: writeFailed ? "pause_write_failed" : last ? "pause_not_verified" : "pause_readback_failed",
  };
}
