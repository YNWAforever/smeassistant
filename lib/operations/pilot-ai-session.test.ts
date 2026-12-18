import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  PILOT_AI_SESSION_RESTORE_RESERVE_MS,
  encodePilotAiControl,
  parsePilotAiSessionApproval,
  parsePilotAiSessionJournal,
  readPilotAiControl,
  restorePilotAiSessionFromJournal,
  runPilotAiSession,
  type PilotAiDeployment,
  type PilotAiSessionBranchControls,
  type PilotAiSessionControls,
  type PilotAiSessionJournal,
} from "./pilot-ai-session";

const SHA = "a".repeat(40);
const APPROVED_AT = "2026-12-16T23:55:00.000Z";
const START = "2026-12-17T00:00:00.000Z";
const END = "2026-12-17T00:20:00.000Z";
const NOW = "2026-12-17T00:01:00.000Z";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "prj_testProject123";
const TEAM_ID = "team_testTeam123";
const approval = {
  version: 1 as const,
  operatorCode: "op-session-01",
  workspaceId: "11111111-1111-4111-8111-111111111111",
  locationSlug: "primary",
  commitSha: SHA,
  branch: "codex/studio-reliability-pilot" as const,
  projectId: PROJECT_ID,
  teamId: TEAM_ID,
  sourceDeploymentId: "dpl_source",
  alias: "smeassistant-studio-reliability.vercel.app",
  budgetId: "test-owner-pilot",
  maxAdditionalReservations: 3,
  approvedAt: APPROVED_AT,
  windowStart: START,
  windowEnd: END,
};
const source: PilotAiDeployment = {
  id: "dpl_source",
  url: "https://source.vercel.app",
  state: "READY",
  environment: "preview",
  commitSha: SHA,
  branch: approval.branch,
  projectId: PROJECT_ID,
};

function sessionDeployment(index: number, sessionId: string): PilotAiDeployment {
  return {
    id: `dpl_temp${index}`,
    url: `https://temp${index}.vercel.app`,
    state: "BUILDING",
    environment: "preview",
    commitSha: SHA,
    branch: approval.branch,
    projectId: PROJECT_ID,
    sessionId,
  };
}

class FakeControls implements PilotAiSessionControls {
  supportsAtomicReservationCap = true;
  controls: PilotAiSessionBranchControls = {
    ai: "true", mail: "true", scans: "true", sessionId: undefined, sessionMaxReservations: undefined,
    budgetId: approval.budgetId, ownerMaxReservations: "6", workspaceIds: approval.workspaceId,
  };
  deployments = new Map<string, PilotAiDeployment>([[source.id, { ...source }]]);
  aliasDeployment = source.id;
  budget: { count: number; nextSlot: number | null; blocked: boolean; ownerReservations?: number } = {
    count: 7, nextSlot: 8, blocked: false, ownerReservations: 0,
  };
  protected = true;
  nowValue = NOW;
  turn: "completed" | "deadline" | "interrupted" | "throw" = "completed";
  calls: string[] = [];
  events: Array<Record<string, unknown>> = [];
  journals: PilotAiSessionJournal[] = [];
  redeployCount = 0;
  waitState = "READY";
  waitAdvanceTo?: string;
  advanceAfterActivateAlias?: string;
  fail: Partial<Record<
    "controls" | "sessionConfigure" | "unpause" | "redeploy" | "wait" | "activateAlias" | "turn" | "repause" | "rollbackAlias"
    | "remove" | "journalPrepared" | "journalActive" | "list" | "retireProbe" | "budgetActivation" | "mailActivation"
    | "ownerCeilingActivation" | "ownerBudgetActivation",
    boolean
  >> = {};
  sessionConfigured?: { sessionId: string; maxReservations: number };

  now() { return new Date(this.nowValue); }
  sleep() { return Promise.resolve(); }
  log(event: Record<string, unknown>) { this.events.push(event); }
  async getBranchControls() {
    this.calls.push("controls");
    if (this.fail.controls) throw new Error("private_controls_error");
    return { ...this.controls };
  }
  async setReservationSession(sessionId: string, maxReservations: number) {
    this.calls.push(`session-config:${sessionId}:${maxReservations}`);
    if (this.fail.sessionConfigure) throw new Error("private_adapter_error");
    this.sessionConfigured = { sessionId, maxReservations };
    this.controls.sessionId = sessionId;
    this.controls.sessionMaxReservations = String(maxReservations);
  }
  async setAiPause(paused: boolean) {
    this.calls.push(`set:${paused}`);
    if (paused ? this.fail.repause : this.fail.unpause) throw new Error("private_adapter_error");
    this.controls.ai = encodePilotAiControl(paused);
  }
  async getDeployment(ref: string) {
    this.calls.push(`get:${ref}`);
    const found = this.deployments.get(ref);
    if (!found) throw new Error("not_found");
    return { ...found };
  }
  async redeploy(from: string, sessionId: string) {
    this.calls.push(`redeploy:${from}:${sessionId}`);
    if (this.fail.redeploy) throw new Error("private_adapter_error");
    this.redeployCount += 1;
    const deployment = sessionDeployment(this.redeployCount, sessionId);
    this.deployments.set(deployment.id, deployment);
    return { ...deployment };
  }
  async listSessionDeployments(sessionId: string) {
    this.calls.push(`list:${sessionId}`);
    if (this.fail.list) throw new Error("private_list_error");
    return [...this.deployments.values()]
      .filter(deployment => deployment.sessionId === sessionId)
      .map(deployment => ({ ...deployment }));
  }
  async waitForDeployment(id: string) {
    this.calls.push(`wait:${id}`);
    if (this.fail.wait) throw new Error("private_adapter_error");
    const deployment = this.deployments.get(id)!;
    deployment.state = this.waitState;
    if (this.waitAdvanceTo) this.nowValue = this.waitAdvanceTo;
    return { ...deployment };
  }
  async getAlias(alias: string) {
    this.calls.push(`alias:get:${alias}`);
    return { deploymentId: this.aliasDeployment };
  }
  async setAlias(alias: string, deploymentId: string) {
    this.calls.push(`alias:set:${deploymentId}`);
    if (deploymentId === source.id && this.fail.rollbackAlias) throw new Error("private_adapter_error");
    if (deploymentId !== source.id && this.fail.activateAlias) throw new Error("private_adapter_error");
    if (!this.deployments.has(deploymentId)) throw new Error("not_found");
    this.aliasDeployment = deploymentId;
    if (deploymentId !== source.id && this.advanceAfterActivateAlias) {
      this.nowValue = this.advanceAfterActivateAlias;
    }
    if (deploymentId !== source.id && this.fail.budgetActivation) this.budget.count += 1;
    if (deploymentId !== source.id && this.fail.ownerBudgetActivation) {
      this.budget.ownerReservations = (this.budget.ownerReservations ?? 0) + 1;
    }
    if (deploymentId !== source.id && this.fail.ownerCeilingActivation) {
      this.controls.ownerMaxReservations = "2";
    }
    if (deploymentId !== source.id && this.fail.mailActivation) this.controls.mail = "";
  }
  async probeProtected() { this.calls.push("probe-protected"); return this.protected; }
  async probeTemporaryRetired(deployment: { id: string; url: string }) {
    this.calls.push(`probe-retired:${deployment.id}`);
    if (this.fail.retireProbe) return false;
    return !this.deployments.has(deployment.id);
  }
  async getBudget() { this.calls.push("budget"); return { ...this.budget }; }
  async removeDeployment(id: string) {
    this.calls.push(`remove:${id}`);
    if (this.fail.remove) throw new Error("private_adapter_error");
    this.deployments.delete(id);
  }
  async awaitOperatorTurn() {
    this.calls.push("turn");
    if (this.turn === "throw") throw new Error("private_provider_error");
    return this.turn;
  }
  async writeJournal(journal: PilotAiSessionJournal) {
    if (journal.status === "prepared" && this.fail.journalPrepared) throw new Error("private_journal_error");
    if (journal.status === "active" && this.fail.journalActive) throw new Error("private_journal_error");
    this.journals.push({ ...journal, temporaryDeployments: journal.temporaryDeployments.map(item => ({ ...item })) });
  }
}

function journal(overrides: Partial<PilotAiSessionJournal> = {}): PilotAiSessionJournal {
  return {
    version: 1,
    sessionId: SESSION_ID,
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
    temporaryDeployments: [],
    status: "prepared",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function ordered(calls: string[], expected: string[]): void {
  let cursor = 0;
  for (const expectedCall of expected) {
    const found = calls.indexOf(expectedCall, cursor);
    expect(found, `missing or out-of-order ${expectedCall} in ${calls.join(" -> ")}`).toBeGreaterThanOrEqual(0);
    cursor = found + 1;
  }
}

describe("pilot AI session control encoding and validation", () => {
  it("uses only values understood by the deployed fail-closed parser", () => {
    expect(encodePilotAiControl(false)).toBe("");
    expect(encodePilotAiControl(true)).toBe("true");
    expect(readPilotAiControl(undefined)).toBe("off");
    expect(readPilotAiControl("")).toBe("off");
    expect(readPilotAiControl("true")).toBe("paused");
    expect(readPilotAiControl("false")).toBe("invalid");
    expect(readPilotAiControl("TRUE")).toBe("invalid");
  });

  it("accepts a bounded canonical approval and rejects unsafe scope or duration", () => {
    expect(parsePilotAiSessionApproval(approval)).toEqual({ ok: true, value: approval });
    for (const patch of [
      { version: 2 }, { operatorCode: "" }, { workspaceId: "bad" }, { locationSlug: " " }, { commitSha: "a".repeat(39) },
      { branch: "main" }, { projectId: "bad" }, { teamId: "team_bad space" }, { sourceDeploymentId: "source" },
      { alias: "https://example.test/path" }, { budgetId: "../bad" }, { maxAdditionalReservations: 0 },
      { maxAdditionalReservations: 4 }, { approvedAt: "2026-12-16T23:54:59Z" }, { windowStart: END, windowEnd: START },
      { windowEnd: "2026-12-17T00:21:00.000Z" }, { extra: "unexpected" },
    ]) {
      expect(parsePilotAiSessionApproval({ ...approval, ...patch })).toEqual({ ok: false, reason: "invalid_approval" });
    }
  });

  it("parses only strict, bounded private recovery journals", () => {
    const valid = journal({
      status: "active",
      temporaryDeployments: [{ id: "dpl_temp1", url: "https://temp1.vercel.app" }],
    });
    expect(parsePilotAiSessionJournal(valid)).toEqual({ ok: true, value: valid });
    for (const patch of [
      { version: 2 }, { sessionId: "bad" }, { status: "running" }, { updatedAt: "2026-12-17T00:00:59.000Z" },
      { createdAt: "2026-12-17T00:01:00Z" }, { temporaryDeployments: [{ id: "dpl_source", url: "https://other.vercel.app" }] },
      { temporaryDeployments: [{ id: "dpl_temp1", url: "https://temp1.vercel.app?redirect=bad" }] },
      { temporaryDeployments: [{ id: "dpl_temp1", url: "https://temp1.vercel.app", extra: true }] },
      { temporaryDeployments: [
        { id: "dpl_temp1", url: "https://temp1.vercel.app" },
        { id: "dpl_temp1", url: "https://temp2.vercel.app" },
      ] },
      { extra: true },
    ]) {
      expect(parsePilotAiSessionJournal({ ...valid, ...patch })).toEqual({ ok: false, reason: "invalid_journal" });
    }
  });
});

describe("validated pilot AI operator session", () => {
  it("runs a read-only plan while live activation is unavailable and changes nothing", async () => {
    const fake = new FakeControls();
    fake.supportsAtomicReservationCap = false;
    const result = await runPilotAiSession(approval, fake, { apply: false });
    expect(result).toMatchObject({
      ok: true, outcome: "dry_run", restoreVerified: true, atomicReservationCapAvailable: false,
    });
    expect(fake.calls.some(call => call.startsWith("set:") || call.startsWith("redeploy:") || call.startsWith("alias:set:")
      || call.startsWith("remove:") || call === "turn")).toBe(false);
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.journals).toEqual([]);
  });

  it("reports the requested workspace's remaining allowance in a read-only plan", async () => {
    const fake = new FakeControls();
    fake.budget = { count: 9, nextSlot: 10, blocked: false, ownerReservations: 4 };
    const result = await runPilotAiSession(
      { ...approval, maxAdditionalReservations: 2 }, fake, { apply: false },
    );
    expect(result).toMatchObject({
      ok: true,
      outcome: "dry_run",
      ownerAllowanceBefore: { reservationsUsed: 4, allowance: 6, remaining: 2 },
    });
    expect(fake.events.at(-1)).toMatchObject({
      event: "session_dry_run_ready",
      ownerAllowance: { reservationsUsed: 4, allowance: 6, remaining: 2 },
    });
    expect(fake.calls.some(call => call.startsWith("set:") || call.startsWith("redeploy:")
      || call.startsWith("alias:set:") || call === "turn")).toBe(false);
  });

  it("allows a session that exactly exhausts the workspace's remaining pilot allowance", async () => {
    const fake = new FakeControls();
    fake.budget = { count: 9, nextSlot: 10, blocked: false, ownerReservations: 3 };
    await expect(runPilotAiSession(approval, fake, { apply: false })).resolves.toMatchObject({
      ok: true,
      outcome: "dry_run",
      ownerAllowanceBefore: { reservationsUsed: 3, allowance: 6, remaining: 3 },
    });
  });

  it("refuses a request larger than the workspace's remaining allowance before any write", async () => {
    const fake = new FakeControls();
    fake.budget = { count: 9, nextSlot: 10, blocked: false, ownerReservations: 4 };
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false,
      outcome: "blocked",
      reason: "owner_allowance_insufficient",
      restoreVerified: true,
      ownerAllowanceBefore: { reservationsUsed: 4, allowance: 6, remaining: 2 },
    });
    expect(fake.calls).not.toContain("turn");
    expect(fake.calls.some(call => call.startsWith("set:") || call.startsWith("redeploy:")
      || call.startsWith("alias:set:") || call.startsWith("remove:"))).toBe(false);
    expect(fake.journals).toEqual([]);
  });

  it.each([
    ["missing owner ceiling", (fake: FakeControls) => { fake.controls.ownerMaxReservations = undefined; }],
    ["zero owner ceiling", (fake: FakeControls) => { fake.controls.ownerMaxReservations = "0"; }],
    ["non-numeric owner ceiling", (fake: FakeControls) => { fake.controls.ownerMaxReservations = "six"; }],
    ["owner ceiling above the global cap", (fake: FakeControls) => { fake.controls.ownerMaxReservations = "21"; }],
    ["missing workspace cohort", (fake: FakeControls) => { fake.controls.workspaceIds = undefined; }],
    ["malformed workspace cohort", (fake: FakeControls) => { fake.controls.workspaceIds = "not-a-workspace"; }],
    ["missing operating budget", (fake: FakeControls) => { fake.controls.budgetId = undefined; }],
    ["different operating budget", (fake: FakeControls) => { fake.controls.budgetId = "another-budget"; }],
  ] as const)("blocks when branch metadata has a %s", async (_name, mutate) => {
    const fake = new FakeControls();
    mutate(fake);
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "blocked", reason: "owner_configuration_invalid", restoreVerified: true,
    });
    expect(fake.calls.some(call => call.startsWith("set:") || call.startsWith("redeploy:")
      || call.startsWith("alias:set:") || call === "turn")).toBe(false);
  });

  it("refuses a workspace outside the deployed pilot cohort even when the global budget is available", async () => {
    const fake = new FakeControls();
    fake.controls.workspaceIds = "99999999-9999-4999-8999-999999999999";
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "blocked", reason: "workspace_not_allowed", restoreVerified: true,
    });
    expect(fake.calls.some(call => call.startsWith("set:") || call.startsWith("redeploy:")
      || call.startsWith("alias:set:") || call === "turn")).toBe(false);
  });

  it.each([
    ["missing owner usage", undefined],
    ["fractional owner usage", 1.5],
    ["negative owner usage", -1],
    ["non-numeric owner usage", Number.NaN],
  ])("fails closed when the ledger returns %s", async (_name, ownerReservations) => {
    const fake = new FakeControls();
    fake.budget = { count: 9, nextSlot: 10, blocked: false, ownerReservations };
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "blocked", reason: "owner_budget_unavailable", restoreVerified: true,
    });
    expect(fake.calls.some(call => call.startsWith("set:") || call.startsWith("redeploy:")
      || call.startsWith("alias:set:") || call === "turn")).toBe(false);
  });

  it("restores without a turn when the workspace's recorded usage changes during activation", async () => {
    const fake = new FakeControls();
    fake.fail.ownerBudgetActivation = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restored_after_failure", reason: "activation_owner_allowance_changed", restoreVerified: true,
    });
    expect(fake.calls).not.toContain("turn");
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
  });

  it("restores without a turn when the deployed owner policy changes during activation", async () => {
    const fake = new FakeControls();
    fake.fail.ownerCeilingActivation = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restored_after_failure", reason: "activation_owner_policy_changed", restoreVerified: true,
    });
    expect(fake.calls).not.toContain("turn");
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
  });

  it("fails closed on live apply until the atomic session reservation cap exists", async () => {
    const fake = new FakeControls();
    fake.supportsAtomicReservationCap = false;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "blocked", reason: "session_cap_unavailable",
      atomicReservationCapAvailable: false, restoreVerified: true,
    });
    expect(JSON.stringify(result)).not.toContain("started");
    expect(fake.calls.some(call => call.startsWith("set:") || call.startsWith("redeploy:") || call.startsWith("alias:set:")
      || call.startsWith("remove:") || call === "turn")).toBe(false);
    expect(fake.journals).toEqual([]);
  });

  it("unpauses only the exact paused candidate, verifies recovery, and removes the temporary deployment", async () => {
    const fake = new FakeControls();
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: true, outcome: "completed", restoreVerified: true, sessionDeploymentId: "dpl_temp1",
      restoredDeploymentId: source.id, temporaryDeploymentsRemoved: ["dpl_temp1"],
      atomicReservationCapAvailable: true,
    });
    ordered(fake.calls, [
      "controls", `get:${source.id}`, "probe-protected", `alias:get:${approval.alias}`, "budget",
      `session-config:${SESSION_ID}:3`, "controls", "set:false", "controls",
      `redeploy:${source.id}:${SESSION_ID}`, "wait:dpl_temp1", "alias:set:dpl_temp1",
      "probe-protected", `alias:get:${approval.alias}`, "controls", "budget", "turn", "set:true",
      `alias:set:${source.id}`, `remove:dpl_temp1`, "probe-retired:dpl_temp1",
    ]);
    expect(fake.sessionConfigured).toEqual({ sessionId: SESSION_ID, maxReservations: 3 });
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
    expect(fake.journals.map(item => item.status)).toEqual(["prepared", "active", "restored"]);
    expect(fake.journals[0].sessionId).toBe(SESSION_ID);
    expect(fake.journals[1].temporaryDeployments).toEqual([{ id: "dpl_temp1", url: "https://temp1.vercel.app" }]);
  });

  it.each([
    ["deadline", "window_deadline_reached"],
    ["throw", "operator_or_provider_failure"],
    ["interrupted", "operator_interrupted"],
  ] as const)("restores immediately when the operator turn ends with %s", async (turn, reason) => {
    const fake = new FakeControls();
    fake.turn = turn;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restored_after_failure", reason, restoreVerified: true,
      restoredDeploymentId: source.id, temporaryDeploymentsRemoved: ["dpl_temp1"],
    });
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
    expect(JSON.stringify(fake.events)).not.toContain("private_provider_error");
  });

  it.each(["redeploy", "wait", "activateAlias"] as const)("restores after a %s failure", async stage => {
    const fake = new FakeControls();
    fake.fail[stage] = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({ ok: false, restoreVerified: true, restoredDeploymentId: source.id });
    expect(result.outcome).toBe("restored_after_failure");
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
    expect([...fake.deployments.keys()]).toEqual([source.id]);
  });

  it("restores when the activation budget changes", async () => {
    const fake = new FakeControls();
    fake.fail.budgetActivation = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restored_after_failure", reason: "activation_budget_changed", restoreVerified: true,
    });
    expect(fake.calls).not.toContain("turn");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
  });

  it("pauses AI and moves traffic back even when an unrelated guard drifted, while reporting restore failure", async () => {
    const fake = new FakeControls();
    fake.fail.mailActivation = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restore_failed", reason: "restore_failed", restoreVerified: false,
    });
    expect(fake.calls).not.toContain("turn");
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
  });

  it("restores a deployment that is not ready before the operator can use it", async () => {
    const fake = new FakeControls();
    fake.waitState = "ERROR";
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restored_after_failure", reason: "build_not_ready", restoreVerified: true,
    });
    expect(fake.calls).not.toContain("turn");
    expect(fake.aliasDeployment).toBe(source.id);
  });

  it("restores a deployment that missed the turn deadline before the operator can use it", async () => {
    const fake = new FakeControls();
    fake.waitAdvanceTo = "2026-12-17T00:19:00.000Z";
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restored_after_failure", reason: "window_elapsed_during_build", restoreVerified: true,
    });
    expect(fake.calls).not.toContain("turn");
    expect(fake.aliasDeployment).toBe(source.id);
  });

  it("restores when the active window expires while verifying activation", async () => {
    const fake = new FakeControls();
    fake.advanceAfterActivateAlias = "2026-12-17T00:19:00.000Z";
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restored_after_failure",
      reason: "window_elapsed_during_activation", restoreVerified: true,
    });
    expect(fake.calls).not.toContain("turn");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
  });

  it.each([
    ["missing ai value", { ai: undefined, mail: "true", scans: "true" }, "precondition_controls_invalid"],
    ["pause", { ai: "false", mail: "true", scans: "true" }, "precondition_controls_invalid"],
    ["mail", { ai: "true", mail: "", scans: "true" }, "precondition_controls_invalid"],
    ["scans", { ai: "true", mail: "true", scans: "false" }, "precondition_controls_invalid"],
  ] as const)("refuses an invalid %s control before any write", async (_name, controls, reason) => {
    const fake = new FakeControls();
    fake.controls = { ...fake.controls, ...controls };
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({ ok: false, outcome: "blocked", reason, restoreVerified: true });
    expect(fake.calls.some(call => call.startsWith("set:") || call.startsWith("redeploy:"))).toBe(false);
  });

  it("refuses when the remote pause configuration cannot be read", async () => {
    const fake = new FakeControls();
    fake.fail.controls = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "blocked", reason: "precondition_controls_invalid", restoreVerified: true,
    });
    expect(fake.calls).not.toContain("set:false");
  });

  it("refuses a different candidate, alias, protection state or budget before writing", async () => {
    const cases: Array<[(fake: FakeControls) => void, string]> = [
      [fake => { fake.deployments.get(source.id)!.commitSha = "b".repeat(40); }, "precondition_deployment_invalid"],
      [fake => { fake.deployments.get(source.id)!.environment = "production"; }, "precondition_deployment_invalid"],
      [fake => { fake.deployments.get(source.id)!.projectId = "prj_otherProject"; }, "precondition_deployment_invalid"],
      [fake => { fake.deployments.get(source.id)!.state = "BUILDING"; }, "precondition_deployment_invalid"],
      [fake => { fake.aliasDeployment = "dpl_other"; }, "precondition_alias_mismatch"],
      [fake => { fake.protected = false; }, "precondition_not_ss_protected"],
      [fake => { fake.budget = { count: 7, nextSlot: null, blocked: true }; }, "budget_blocked"],
      [fake => { fake.budget = { count: 7, nextSlot: 9, blocked: false }; }, "budget_blocked"],
      [fake => { fake.budget = { count: 18, nextSlot: 19, blocked: false }; }, "budget_insufficient"],
    ];
    for (const [mutate, reason] of cases) {
      const fake = new FakeControls();
      mutate(fake);
      const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
      expect(result).toMatchObject({ ok: false, outcome: "blocked", reason, restoreVerified: true });
      expect(fake.calls.some(call => call.startsWith("set:") || call.startsWith("redeploy:"))).toBe(false);
    }
  });

  it("enforces the approved window on both sides and reserves restoration time", async () => {
    const early = new FakeControls();
    early.nowValue = "2026-12-16T23:59:59.000Z";
    expect(await runPilotAiSession(approval, early, { apply: true })).toMatchObject({ outcome: "blocked", reason: "window_not_started" });
    const late = new FakeControls();
    late.nowValue = new Date(Date.parse(END) - PILOT_AI_SESSION_RESTORE_RESERVE_MS + 1).toISOString();
    expect(await runPilotAiSession(approval, late, { apply: true })).toMatchObject({ outcome: "blocked", reason: "window_too_late" });
    const expired = new FakeControls();
    expired.nowValue = END;
    expect(await runPilotAiSession(approval, expired, { apply: true })).toMatchObject({ outcome: "blocked", reason: "window_too_late" });
  });

  it("retries restoration and reports a critical failure when the alias cannot be rolled back", async () => {
    const fake = new FakeControls();
    fake.fail.rollbackAlias = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({ ok: false, outcome: "restore_failed", reason: "restore_failed", restoreVerified: false });
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).not.toBe(source.id);
    expect(fake.calls.filter(call => call === `alias:set:${source.id}`).length).toBe(2);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
  });

  it("reports critical failure if the paused control cannot be restored", async () => {
    const fake = new FakeControls();
    fake.fail.repause = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({ ok: false, outcome: "restore_failed", restoreVerified: false });
    expect(fake.controls.ai).toBe("");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
  });

  it("will not unpause when the recovery journal cannot be recorded", async () => {
    const fake = new FakeControls();
    fake.fail.journalPrepared = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({ ok: false, outcome: "blocked", reason: "journal_unavailable", restoreVerified: true });
    expect(fake.calls).not.toContain("set:false");
    expect(fake.controls.ai).toBe("true");
  });

  it("restores without unpausing when the approved session cap cannot be written", async () => {
    const fake = new FakeControls();
    fake.fail.sessionConfigure = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restored_after_failure", reason: "session_configuration_failed", restoreVerified: true,
    });
    expect(fake.calls).not.toContain("set:false");
    expect(fake.journals.map(item => item.status)).toEqual(["prepared", "restored"]);
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
  });

  it("restores without unpausing when the effective session cap differs from the approval", async () => {
    const fake = new FakeControls();
    const configure = fake.setReservationSession.bind(fake);
    fake.setReservationSession = async (sessionId, maxReservations) => {
      await configure(sessionId, maxReservations);
      fake.controls.sessionMaxReservations = "2";
    };
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restored_after_failure", reason: "session_configuration_failed", restoreVerified: true,
    });
    expect(fake.calls).not.toContain("set:false");
    expect(fake.controls.ai).toBe("true");
  });

  it("will not unpause without a journal writer", async () => {
    const fake = new FakeControls();
    Object.defineProperty(fake, "writeJournal", { value: undefined, configurable: true });
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({ ok: false, outcome: "blocked", reason: "journal_unavailable", restoreVerified: true });
    expect(fake.calls).not.toContain("set:false");
  });

  it("restores and journals when recording the temporary deployment fails", async () => {
    const fake = new FakeControls();
    fake.fail.journalActive = true;
    const result = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(result).toMatchObject({
      ok: false, outcome: "restored_after_failure", reason: "journal_unavailable", restoreVerified: true,
      temporaryDeploymentsRemoved: ["dpl_temp1"],
    });
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.journals.map(item => item.status)).toEqual(["prepared", "restored"]);
  });

  it("keeps a redoable restore journal when temporary retirement fails", async () => {
    const fake = new FakeControls();
    fake.fail.remove = true;
    const first = await runPilotAiSession(approval, fake, { apply: true, sessionId: SESSION_ID });
    expect(first).toMatchObject({ ok: false, outcome: "restore_failed", restoreVerified: false });
    expect(fake.journals.at(-1)?.status).toBe("restore_failed");
    expect(fake.journals.at(-1)?.temporaryDeployments).toHaveLength(1);
    expect(fake.deployments.has("dpl_temp1")).toBe(true);

    fake.fail.remove = false;
    const resumed = await restorePilotAiSessionFromJournal(fake.journals.at(-1), fake, {
      alias: approval.alias, projectId: approval.projectId, teamId: approval.teamId, budgetId: approval.budgetId,
    });
    expect(resumed).toMatchObject({
      ok: true, outcome: "restored", restore: { restoreVerified: true, removed: ["dpl_temp1"] },
    });
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.controls.ai).toBe("true");
  });
});

describe("journal-based restoration without an active window", () => {
  it("discovers and removes a deployment created in the crash window after expiry, without a turn", async () => {
    const fake = new FakeControls();
    fake.nowValue = "2026-12-18T12:00:00.000Z";
    const orphan = sessionDeployment(1, SESSION_ID);
    fake.deployments.set(orphan.id, orphan);
    fake.aliasDeployment = orphan.id;
    fake.controls.ai = "";
    const turn = vi.spyOn(fake, "awaitOperatorTurn");
    const prepared = journal();
    const result = await restorePilotAiSessionFromJournal(prepared, fake, {
      alias: approval.alias, projectId: approval.projectId, teamId: approval.teamId, budgetId: approval.budgetId,
    });
    expect(result).toMatchObject({
      ok: true, outcome: "restored",
      restore: {
        restoreVerified: true, removed: ["dpl_temp1"], failedRemovals: [],
        controlPaused: true, aliasRestored: true, protected: true, sourceReady: true,
        discoveryVerified: true, retirementVerified: true,
      },
    });
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
    expect(turn).not.toHaveBeenCalled();
  });

  it("does not delete a journal-listed deployment whose exact metadata does not match", async () => {
    const fake = new FakeControls();
    const unrelated: PilotAiDeployment = {
      id: "dpl_unrelated",
      url: "https://unrelated.vercel.app",
      state: "READY",
      environment: "preview",
      commitSha: SHA,
      branch: approval.branch,
      projectId: PROJECT_ID,
      sessionId: randomUUID(),
    };
    fake.deployments.set(unrelated.id, unrelated);
    const result = await restorePilotAiSessionFromJournal(journal({
      status: "active",
      temporaryDeployments: [{ id: unrelated.id, url: unrelated.url }],
    }), fake, {
      alias: approval.alias, projectId: approval.projectId, teamId: approval.teamId, budgetId: approval.budgetId,
    });
    expect(result).toMatchObject({ ok: false, outcome: "restore_failed" });
    expect(fake.deployments.has(unrelated.id)).toBe(true);
    expect(fake.calls).not.toContain(`remove:${unrelated.id}`);
  });

  it("rejects invalid journals and pinned-scope mismatches without touching controls", async () => {
    const fake = new FakeControls();
    expect(await restorePilotAiSessionFromJournal({ ...journal(), version: 2 }, fake)).toEqual({
      ok: false, outcome: "invalid_journal", reason: "invalid_journal", restoreVerified: false,
    });
    expect(await restorePilotAiSessionFromJournal(journal(), fake, {
      alias: "smeassistant-other.vercel.app",
      projectId: approval.projectId, teamId: approval.teamId, budgetId: approval.budgetId,
    })).toEqual({
      ok: false, outcome: "blocked", reason: "journal_scope_mismatch", restoreVerified: false,
    });
    expect(fake.calls).toEqual([]);
  });

  it("reports discovery failure while still making a best-effort pause and alias repair", async () => {
    const fake = new FakeControls();
    fake.fail.list = true;
    fake.controls.ai = "";
    fake.aliasDeployment = "dpl_temp1";
    const active = sessionDeployment(1, SESSION_ID);
    fake.deployments.set(active.id, active);
    const result = await restorePilotAiSessionFromJournal(journal({
      status: "active",
      temporaryDeployments: [{ id: active.id, url: active.url }],
    }), fake, {
      alias: approval.alias, projectId: approval.projectId, teamId: approval.teamId, budgetId: approval.budgetId,
    });
    expect(result).toMatchObject({
      ok: false, outcome: "restore_failed",
      restore: { restoreVerified: false, controlPaused: true, aliasRestored: true, discoveryVerified: false },
    });
    expect(fake.controls.ai).toBe("true");
    expect(fake.aliasDeployment).toBe(source.id);
    expect(fake.deployments.has("dpl_temp1")).toBe(false);
  });
});
