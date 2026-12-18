import { describe, expect, it, vi } from "vitest";
import { PILOT_AI_BASE_URL, PILOT_AI_MODEL, pilotAiBudgetDigest, pilotAiIdempotencyKey } from "@/lib/studio/pilot-ai";
import type { StoredEvent } from "@/lib/repositories/pilot-ai-ledger";
import { buildPilotAiControlSnapshot, emergencyPausePilotAi } from "./pilot-ai-control-plane";
import type { PilotAiSessionBranchControls, PilotAiSessionControls, PilotAiSessionJournal } from "./pilot-ai-session";
import { parsePilotAiControlCliArgs } from "../../scripts/ops/pilot-ai-control";

const bucketKey = "studio-preview-ai:control-test";
const digest = pilotAiBudgetDigest(bucketKey);
const hk = "11111111-1111-4111-8111-111111111111";
const tw = "22222222-2222-4222-8222-222222222222";
const actor = "33333333-3333-4333-8333-333333333333";
const sessionHk = "44444444-4444-4444-8444-444444444444";
const sessionTw = "55555555-5555-4555-8555-555555555555";

const branch = (overrides: Partial<PilotAiSessionBranchControls> = {}): PilotAiSessionBranchControls => ({
  ai: "true", mail: "true", scans: "true", sessionId: sessionHk, sessionMaxReservations: "3",
  budgetId: "control-test", model: PILOT_AI_MODEL, baseUrl: PILOT_AI_BASE_URL, keySlot: "standby",
  primaryKeyPresent: true, standbyKeyPresent: true, ownerMaxReservations: "3",
  workspaceIds: `${hk},${tw}`, ...overrides,
});

const baseline = (): StoredEvent => ({
  idempotency_key: pilotAiIdempotencyKey(digest, "baseline"), event: "pilot.ai_baseline",
  payload: { version: 1, budget_digest: digest, starting_count: 0, evidence_digest: "a".repeat(64), operator_code: "OP-TEST" },
});

let serial = 0;
function attempt(): string {
  serial += 1;
  return `60000000-0000-4000-8000-${String(serial).padStart(12, "0")}`;
}

function reserved(slot: number, workspaceId: string, pilotSessionId: string, attemptId: string): StoredEvent {
  return {
    idempotency_key: pilotAiIdempotencyKey(digest, "reserved", slot), event: "pilot.ai_reserved",
    created_at: `2026-12-18T12:${String(slot).padStart(2, "0")}:00.000Z`,
    payload: {
      version: 1, budget_digest: digest, slot, attempt_id: attemptId, workspace_id: workspaceId,
      actor_id: actor, purpose: "studio_answer", conversation_id: null, run_id: null,
      provider_session_id: `70000000-0000-4000-8000-${String(slot).padStart(12, "0")}`, pilot_session_id: pilotSessionId,
    },
  };
}

function settled(slot: number, attemptId: string, overrides: Record<string, unknown> = {}): StoredEvent {
  return {
    idempotency_key: pilotAiIdempotencyKey(digest, "settled", slot), event: "pilot.ai_settled",
    created_at: `2026-12-18T12:${String(slot).padStart(2, "0")}:30.000Z`,
    payload: {
      version: 1, budget_digest: digest, slot, attempt_id: attemptId, state: "reported",
      input_tokens: 100, output_tokens: 20, provider_request_id: `provider-${slot}`, reason: "ok", ...overrides,
    },
  };
}

function journal(sessionId: string, workspaceId: string, status: PilotAiSessionJournal["status"], updatedAt: string): PilotAiSessionJournal {
  return {
    version: 1, sessionId, operatorCode: "OP-TEST", workspaceId, locationSlug: "primary", commitSha: "a".repeat(40),
    branch: "codex/studio-reliability-pilot", projectId: "prj_controltest", teamId: "team_controltest",
    alias: "smeassistant-studio-reliability.vercel.app", sourceDeploymentId: "dpl_source", budgetId: "control-test",
    temporaryDeployments: status === "restored" ? [] : [{ id: "dpl_temp", url: "https://temp.vercel.app" }],
    status, createdAt: "2026-12-18T12:00:00.000Z", updatedAt,
  };
}

describe("pilot AI control-plane snapshot", () => {
  it("reports secret-free provider config, healthy last attempt, per-owner allowance and explicit outcomes from one ledger", () => {
    const a1 = attempt(); const a2 = attempt(); const a3 = attempt();
    const snapshot = buildPilotAiControlSnapshot({
      now: new Date("2026-12-18T12:10:00.000Z"), branch: branch(),
      ledger: { count: 3, events: [
        baseline(), reserved(1, hk, sessionHk, a1), settled(1, a1),
        reserved(2, hk, sessionHk, a2), settled(2, a2),
        reserved(3, tw, sessionTw, a3), settled(3, a3),
      ] },
      journals: [journal(sessionHk, hk, "restored", "2026-12-18T12:05:00.000Z"), journal(sessionTw, tw, "active", "2026-12-18T12:08:00.000Z")],
      usableOutcomes: { [hk]: 1 },
    });
    expect(snapshot.controls).toMatchObject({ ai: "paused", mail: "paused", scans: "paused", ownerMaxReservations: 3 });
    expect(snapshot.provider).toMatchObject({ model: PILOT_AI_MODEL, baseUrl: PILOT_AI_BASE_URL, keySlot: "standby", credentialPresent: true, health: "healthy" });
    expect(snapshot.budget).toMatchObject({ count: 3, remainingReservations: 17, blocked: false, nextSlot: 4 });
    expect(snapshot.owners).toEqual([
      expect.objectContaining({ workspaceId: hk, reservationsUsed: 2, allowance: 3, remaining: 1, reportedSettlements: 2, inputTokens: 200, usableOutcomes: 1 }),
      expect.objectContaining({ workspaceId: tw, reservationsUsed: 1, allowance: 3, remaining: 2, reportedSettlements: 1, usableOutcomes: null }),
    ]);
    expect(snapshot.sessions.map(row => [row.sessionId, row.status, row.stale, row.reservations])).toEqual([
      [sessionHk, "restored", false, 2], [sessionTw, "active", false, 1],
    ]);
    expect(snapshot.alerts).toContainEqual({ severity: "warning", code: "active_session_restore_required" });
    expect(JSON.stringify(snapshot)).not.toContain("provider-1");
  });

  it("surfaces stale and failed sessions, unknown settlements and missing standby credentials", () => {
    const a1 = attempt();
    const snapshot = buildPilotAiControlSnapshot({
      now: new Date("2026-12-18T13:00:00.000Z"), branch: branch({ keySlot: "standby", standbyKeyPresent: false }),
      ledger: { count: 1, events: [
        baseline(), reserved(1, hk, sessionHk, a1),
        settled(1, a1, { state: "unknown", input_tokens: null, output_tokens: null, provider_request_id: null, reason: "provider_http_error" }),
      ] },
      journals: [journal(sessionHk, hk, "restore_failed", "2026-12-18T12:05:00.000Z"), journal(sessionTw, tw, "active", "2026-12-18T12:08:00.000Z")],
    });
    expect(snapshot.provider).toMatchObject({ health: "blocked", reason: "credential_missing" });
    expect(snapshot.budget.blocked).toBe(true);
    expect(snapshot.owners[0]).toMatchObject({ reservationsUsed: 1, remaining: 2, unknownSettlements: 1 });
    expect(snapshot.alerts.map(alert => alert.code)).toEqual(expect.arrayContaining([
      "provider_configuration_invalid", "restore_failed", "stale_session", "unknown_settlement", "ledger_invalid",
    ]));
  });

  it("reports an unavailable ledger, malformed allowance and unconfirmed pause without claiming readiness", () => {
    const snapshot = buildPilotAiControlSnapshot({
      now: new Date("2026-12-18T12:10:00.000Z"), ledger: null,
      branch: branch({ ai: "", mail: "", scans: "invalid", ownerMaxReservations: "0", keySlot: "unknown" }),
    });
    expect(snapshot.controls).toMatchObject({ ai: "off", mail: "off", scans: "invalid", ownerMaxReservations: null });
    expect(snapshot.provider).toMatchObject({ keySlot: "invalid", credentialPresent: false, health: "blocked" });
    expect(snapshot.budget).toMatchObject({ ledgerAvailable: false, blocked: true, remainingReservations: null });
    expect(snapshot.alerts.map(alert => alert.code)).toEqual(expect.arrayContaining([
      "owner_allowance_invalid", "ledger_unavailable", "provider_configuration_invalid",
      "mail_pause_not_confirmed", "scan_pause_not_confirmed", "ai_not_paused_without_active_session",
    ]));
  });
});

describe("emergency pause", () => {
  const controls = (overrides: Partial<Pick<PilotAiSessionControls, "setAiPause" | "getBranchControls" | "sleep">> = {}) => ({
    setAiPause: vi.fn(async () => {}), getBranchControls: vi.fn(async () => branch()), sleep: vi.fn(async () => {}), ...overrides,
  });

  it("writes only the AI pause and verifies bounded read-back", async () => {
    const fake = controls({ getBranchControls: vi.fn().mockResolvedValueOnce(branch({ ai: "" })).mockResolvedValueOnce(branch()) });
    await expect(emergencyPausePilotAi(fake as never, { delayMs: 1 })).resolves.toMatchObject({ ok: true, aiPaused: true, mailPaused: true, scansPaused: true });
    expect(fake.setAiPause).toHaveBeenCalledExactlyOnceWith(true);
    expect(fake.sleep).toHaveBeenCalledOnce();
  });

  it("retries a failed write and fails closed when pause cannot be verified", async () => {
    const recovered = controls({ setAiPause: vi.fn().mockRejectedValueOnce(new Error("temporary")).mockResolvedValueOnce(undefined) });
    await expect(emergencyPausePilotAi(recovered as never, { delayMs: 0 })).resolves.toMatchObject({ ok: true, writeAttempts: 2 });
    const failed = controls({ getBranchControls: vi.fn(async () => branch({ ai: "" })) });
    await expect(emergencyPausePilotAi(failed as never, { readAttempts: 2, delayMs: 0 }))
      .resolves.toMatchObject({ ok: false, aiPaused: false, readAttempts: 2, reason: "pause_not_verified" });
  });
});

describe("pilot AI control CLI arguments", () => {
  it("accepts read-only status with repeated journals and rejects mixed mutation flags", () => {
    expect(parsePilotAiControlCliArgs(["--status", "--journal", "a.json", "--journal", "b.json"]))
      .toEqual({ mode: "status", journalPaths: ["a.json", "b.json"] });
    expect(parsePilotAiControlCliArgs(["--pause"])).toEqual({ mode: "pause", journalPaths: [] });
    expect(() => parsePilotAiControlCliArgs(["--pause", "--status"])).toThrow("invalid_arguments");
    expect(() => parsePilotAiControlCliArgs(["--pause", "--journal", "a.json"])).toThrow("invalid_arguments");
  });
});
