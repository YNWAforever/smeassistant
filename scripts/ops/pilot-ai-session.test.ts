import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parsePilotAiSessionCliArgs,
  parsePilotAiSessionOperatorConfig,
  runPilotAiSessionCli,
} from "./pilot-ai-session";
import type {
  PilotAiDeployment,
  PilotAiSessionBranchControls,
  PilotAiSessionControls,
  PilotAiSessionJournal,
} from "../../lib/operations/pilot-ai-session";
import { encodePilotAiControl } from "../../lib/operations/pilot-ai-session";

const teamId = "team_testTeam123";
const projectId = "prj_testProject123";
const alias = "smeassistant-studio-reliability.vercel.app";
const branch = "codex/studio-reliability-pilot";
const commitSha = "a".repeat(40);
const sessionId = "22222222-2222-4222-8222-222222222222";
const databaseUrl = "postgresql://pilot_reader:credential@127.0.0.1:5432/preview";
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function tempDirectory(prefix: string): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

function fixtureFiles() {
  const base = tempDirectory("pilot-session-cli-");
  const repository = path.join(base, "repo");
  const projectDirectory = path.join(base, "linked");
  const privateDirectory = path.join(base, "private");
  mkdirSync(repository, { recursive: true });
  mkdirSync(path.join(projectDirectory, ".vercel"), { recursive: true });
  mkdirSync(privateDirectory, { recursive: true });
  writeFileSync(path.join(projectDirectory, ".vercel", "project.json"), JSON.stringify({
    projectId, orgId: teamId, projectName: "smeassistant",
  }));
  return { base, repository, projectDirectory, privateDirectory };
}

const approval = {
  version: 1,
  operatorCode: "op-session-01",
  workspaceId: "11111111-1111-4111-8111-111111111111",
  locationSlug: "primary",
  commitSha,
  branch,
  projectId,
  teamId,
  sourceDeploymentId: "dpl_source",
  alias,
  budgetId: "test-owner-pilot",
  maxAdditionalReservations: 3,
  approvedAt: "2026-12-16T23:55:00.000Z",
  windowStart: "2026-12-17T00:00:00.000Z",
  windowEnd: "2026-12-17T00:20:00.000Z",
};

class MemoryControls implements PilotAiSessionControls {
  supportsAtomicReservationCap = true;
  paused = true;
  deployments = new Map<string, PilotAiDeployment>([["dpl_source", {
    id: "dpl_source", url: "https://source.vercel.app", state: "READY", environment: "preview",
    commitSha, branch, projectId,
  }]]);
  aliasDeployment = "dpl_source";
  budget: { count: number; nextSlot: number | null; blocked: boolean; ownerReservations?: number } = {
    count: 7, nextSlot: 8, blocked: false, ownerReservations: 0,
  };
  protected = true;
  sessionId: string | undefined;
  sessionMaxReservations: string | undefined;
  nowValue = "2026-12-17T00:01:00.000Z";
  redeployCount = 0;
  turnCalled = false;
  removeFails = false;
  ownerBudgetDriftOnActivation = false;

  now() { return new Date(this.nowValue); }
  async getBranchControls() {
    return {
      ai: encodePilotAiControl(this.paused),
      mail: "true",
      scans: "true",
      sessionId: this.sessionId,
      sessionMaxReservations: this.sessionMaxReservations,
      budgetId: approval.budgetId,
      ownerMaxReservations: "6",
      workspaceIds: approval.workspaceId,
    } satisfies PilotAiSessionBranchControls;
  }
  async setReservationSession(id: string, maxReservations: number) {
    this.sessionId = id;
    this.sessionMaxReservations = String(maxReservations);
  }
  async setAiPause(paused: boolean) { this.paused = paused; }
  async getDeployment(reference: string) {
    const deployment = this.deployments.get(reference);
    if (!deployment) throw new Error("not_found");
    return { ...deployment };
  }
  async redeploy(_source: string, id: string) {
    this.redeployCount += 1;
    const deployment: PilotAiDeployment = {
      id: `dpl_temp${this.redeployCount}`, url: `https://temp${this.redeployCount}.vercel.app`,
      state: "BUILDING", environment: "preview", commitSha, branch, projectId, sessionId: id,
    };
    this.deployments.set(deployment.id, deployment);
    return { ...deployment };
  }
  async listSessionDeployments(id: string) {
    return [...this.deployments.values()].filter(item => item.sessionId === id).map(item => ({ ...item }));
  }
  async waitForDeployment(id: string) {
    const deployment = this.deployments.get(id)!;
    deployment.state = "READY";
    return { ...deployment };
  }
  async getAlias() { return { deploymentId: this.aliasDeployment }; }
  async setAlias(_alias: string, id: string) {
    this.aliasDeployment = id;
    if (id !== "dpl_source" && this.ownerBudgetDriftOnActivation && this.budget.ownerReservations !== undefined) {
      this.budget.ownerReservations += 1;
    }
  }
  async probeProtected() { return this.protected; }
  async probeTemporaryRetired(deployment: { id: string }) { return !this.deployments.has(deployment.id); }
  async getBudget() { return { ...this.budget }; }
  async removeDeployment(id: string) {
    if (this.removeFails) throw new Error("remove_failed");
    this.deployments.delete(id);
  }
  async awaitOperatorTurn(): Promise<"completed" | "deadline" | "interrupted"> {
    this.turnCalled = true;
    return "completed";
  }
}

function envFor(files: ReturnType<typeof fixtureFiles>, overrides: Record<string, string | undefined> = {}) {
  return {
    AI_DRAFTS_PAUSED: "true",
    PILOT_AI_SESSION_DATABASE_URL: databaseUrl,
    PILOT_AI_SESSION_BUDGET_ID: "test-owner-pilot",
    PILOT_AI_SESSION_TEAM_ID: teamId,
    PILOT_AI_SESSION_PROJECT_ID: projectId,
    PILOT_AI_SESSION_ALIAS: alias,
    PILOT_AI_SESSION_VERCEL_CWD: files.projectDirectory,
    ...overrides,
  };
}

function writeApproval(files: ReturnType<typeof fixtureFiles>, value: unknown = approval): string {
  const file = path.join(files.privateDirectory, "approval.json");
  writeFileSync(file, JSON.stringify(value));
  return file;
}

function writePrivateJournal(file: string, value: unknown): void {
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

describe("pilot AI session operator arguments and configuration", () => {
  it("requires an approval for a plan, both paths for apply, and a dedicated restore form", () => {
    expect(parsePilotAiSessionCliArgs(["--help"])).toEqual({ help: true });
    expect(parsePilotAiSessionCliArgs(["--approval", "approval.json"]))
      .toEqual({ mode: "plan", approvalPath: "approval.json" });
    expect(parsePilotAiSessionCliArgs([
      "--approval", "approval.json", "--journal", "C:\\private\\journal.json", "--apply",
    ])).toEqual({ mode: "apply", approvalPath: "approval.json", journalPath: "C:\\private\\journal.json" });
    expect(parsePilotAiSessionCliArgs(["--restore", "C:\\private\\journal.json"]))
      .toEqual({ mode: "restore", journalPath: "C:\\private\\journal.json" });
    for (const invalid of [
      [], ["--apply"], ["--approval", "a", "--apply"], ["--approval", "a", "--journal", "j"],
      ["--approval", "a", "--apply", "--restore", "j"], ["--approval", "a", "--approval", "b"],
      ["--approval", "--apply"], ["--unknown", "value"], ["--restore"],
    ]) expect(() => parsePilotAiSessionCliArgs(invalid)).toThrow("invalid_arguments");
  });

  it("validates all pinned environment values without emitting credentials", () => {
    const files = fixtureFiles();
    const config = parsePilotAiSessionOperatorConfig(envFor(files), files.base);
    expect(config).toMatchObject({
      databaseUrl, budgetId: approval.budgetId, teamId, projectId, alias,
      projectDirectory: files.projectDirectory,
    });
    for (const key of [
      "PILOT_AI_SESSION_DATABASE_URL", "PILOT_AI_SESSION_BUDGET_ID", "PILOT_AI_SESSION_TEAM_ID",
      "PILOT_AI_SESSION_PROJECT_ID", "PILOT_AI_SESSION_ALIAS",
    ]) {
      expect(() => parsePilotAiSessionOperatorConfig(envFor(files, { [key]: "" }), files.base))
        .toThrow("operator_configuration_invalid");
    }
    expect(() => parsePilotAiSessionOperatorConfig(
      envFor(files, { PILOT_AI_SESSION_DATABASE_URL: "not a database credential" }), files.base,
    )).toThrow("operator_configuration_invalid");
  });
});

describe("pilot AI session operator command", () => {
  it("refuses to run without the local paused-state guard and never prints secrets", async () => {
    const files = fixtureFiles();
    const lines: string[] = [];
    const createControls = vi.fn(() => new MemoryControls());
    const code = await runPilotAiSessionCli(["--approval", writeApproval(files)], {
      env: envFor(files, { AI_DRAFTS_PAUSED: "" }),
      log: line => lines.push(line),
      repositoryRoot: files.repository,
      createControls,
    });
    expect(code).toBe(2);
    expect(createControls).not.toHaveBeenCalled();
    expect(JSON.parse(lines[0])).toMatchObject({ ok: false, reason: "paused_state_not_confirmed" });
    expect(lines.join("\n")).not.toContain("pilot_reader");
  });

  it("prints a read-only plan for the pinned scope without creating a journal", async () => {
    const files = fixtureFiles();
    const lines: string[] = [];
    const controls = new MemoryControls();
    controls.supportsAtomicReservationCap = false;
    const code = await runPilotAiSessionCli(["--approval", writeApproval(files)], {
      env: envFor(files),
      log: line => lines.push(line),
      repositoryRoot: files.repository,
      createControls: () => controls,
    });
    expect(code).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({
      mode: "plan", ok: true, outcome: "dry_run", atomicReservationCapAvailable: false,
      restoreVerified: true,
    });
    expect(controls.paused).toBe(true);
    expect(lines.join("\n")).not.toContain("pilot_reader");
  });

  it("reports the workspace allowance in a read-only plan for a two-reservation approval", async () => {
    const files = fixtureFiles();
    const lines: string[] = [];
    const controls = new MemoryControls();
    controls.budget = { count: 9, nextSlot: 10, blocked: false, ownerReservations: 4 };
    const code = await runPilotAiSessionCli(["--approval", writeApproval(files, {
      ...approval, maxAdditionalReservations: 2,
    })], {
      env: envFor(files), log: line => lines.push(line), repositoryRoot: files.repository,
      createControls: () => controls,
    });
    expect(code).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({
      mode: "plan",
      ok: true,
      outcome: "dry_run",
      ownerAllowanceBefore: { reservationsUsed: 4, allowance: 6, remaining: 2 },
    });
    expect(controls.paused).toBe(true);
    expect(controls.turnCalled).toBe(false);
  });

  it("refuses an over-ceiling live approval without writing a journal, changing controls or invoking a turn", async () => {
    const files = fixtureFiles();
    const journalPath = path.join(files.privateDirectory, "session.json");
    const lines: string[] = [];
    const controls = new MemoryControls();
    controls.budget = { count: 9, nextSlot: 10, blocked: false, ownerReservations: 4 };
    const code = await runPilotAiSessionCli([
      "--approval", writeApproval(files), "--journal", journalPath, "--apply",
    ], {
      env: envFor(files), log: line => lines.push(line), repositoryRoot: files.repository,
      createControls: () => controls,
    });
    expect(code).toBe(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      mode: "apply",
      ok: false,
      outcome: "blocked",
      reason: "owner_allowance_insufficient",
      restoreVerified: true,
      ownerAllowanceBefore: { reservationsUsed: 4, allowance: 6, remaining: 2 },
    });
    expect(existsSync(journalPath)).toBe(false);
    expect(controls.paused).toBe(true);
    expect(controls.aliasDeployment).toBe("dpl_source");
    expect(controls.deployments.has("dpl_temp1")).toBe(false);
    expect(controls.turnCalled).toBe(false);
    expect(lines.join("\n")).not.toContain(approval.workspaceId);
  });

  it("restores a simulated live session when owner usage drifts before activation", async () => {
    const files = fixtureFiles();
    const journalPath = path.join(files.privateDirectory, "session.json");
    const lines: string[] = [];
    const controls = new MemoryControls();
    controls.ownerBudgetDriftOnActivation = true;
    const code = await runPilotAiSessionCli([
      "--approval", writeApproval(files), "--journal", journalPath, "--apply",
    ], {
      env: envFor(files), log: line => lines.push(line), repositoryRoot: files.repository,
      createControls: () => controls,
    });
    expect(code).toBe(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      mode: "apply",
      ok: false,
      outcome: "restored_after_failure",
      reason: "activation_owner_allowance_changed",
      restoreVerified: true,
    });
    expect(controls.paused).toBe(true);
    expect(controls.aliasDeployment).toBe("dpl_source");
    expect(controls.deployments.has("dpl_temp1")).toBe(false);
    expect(controls.turnCalled).toBe(false);
    expect(JSON.parse(readFileSync(journalPath, "utf8"))).toMatchObject({ status: "restored" });
  });

  it("keeps raw dependency errors and credentials out of operator output", async () => {
    const files = fixtureFiles();
    const lines: string[] = [];
    const code = await runPilotAiSessionCli(["--approval", writeApproval(files)], {
      env: envFor(files),
      log: line => lines.push(line),
      repositoryRoot: files.repository,
      createControls: async () => {
        throw new Error("postgresql://pilot_reader:sentinel-pw@db.internal/preview OPENCODE_API_KEY=raw-key");
      },
    });
    expect(code).toBe(1);
    expect(JSON.parse(lines[0])).toEqual({
      ok: false, mode: "plan", outcome: "blocked", reason: "unexpected_error",
    });
    expect(lines.join("\n")).not.toContain("sentinel-pw");
    expect(lines.join("\n")).not.toContain("raw-key");
  });

  it("rejects approval and journal scope errors before creating controls or writing", async () => {
    const files = fixtureFiles();
    const createControls = vi.fn(() => new MemoryControls());
    const lines: string[] = [];
    const wrongApproval = writeApproval(files, { ...approval, budgetId: "another-pilot" });
    expect(await runPilotAiSessionCli(["--approval", wrongApproval], {
      env: envFor(files), log: line => lines.push(line), repositoryRoot: files.repository, createControls,
    })).toBe(2);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ ok: false, reason: "approval_scope_mismatch" });

    const insideRepository = path.join(files.repository, "session.json");
    const code = await runPilotAiSessionCli([
      "--approval", writeApproval(files), "--journal", insideRepository, "--apply",
    ], {
      env: envFor(files), log: line => lines.push(line), repositoryRoot: files.repository, createControls,
    });
    expect(code).toBe(2);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ ok: false, reason: "journal_inside_repository" });
    expect(createControls).not.toHaveBeenCalled();
    expect(existsSync(insideRepository)).toBe(false);
  });

  it("fails live apply closed before any mutation while the atomic cap is unavailable", async () => {
    const files = fixtureFiles();
    const journalPath = path.join(files.privateDirectory, "session.json");
    const controls = new MemoryControls();
    controls.supportsAtomicReservationCap = false;
    const lines: string[] = [];
    const code = await runPilotAiSessionCli([
      "--approval", writeApproval(files), "--journal", journalPath, "--apply",
    ], {
      env: envFor(files), log: line => lines.push(line), repositoryRoot: files.repository,
      createControls: () => controls,
    });
    expect(code).toBe(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      mode: "apply", ok: false, outcome: "blocked", reason: "session_cap_unavailable",
    });
    expect(existsSync(journalPath)).toBe(false);
    expect(controls.paused).toBe(true);
    expect(controls.turnCalled).toBe(false);
  });

  it("persists prepared, active and restored journals through a completed operator session", async () => {
    const files = fixtureFiles();
    const journalPath = path.join(files.privateDirectory, "session.json");
    const controls = new MemoryControls();
    const lines: string[] = [];
    const code = await runPilotAiSessionCli([
      "--approval", writeApproval(files), "--journal", journalPath, "--apply",
    ], {
      env: envFor(files), log: line => lines.push(line), repositoryRoot: files.repository,
      createControls: () => controls,
    });
    expect(code).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({
      mode: "apply", ok: true, outcome: "completed", restoreVerified: true,
      temporaryDeploymentsRemoved: ["dpl_temp1"],
    });
    const saved = JSON.parse(readFileSync(journalPath, "utf8")) as PilotAiSessionJournal;
    expect(saved).toMatchObject({
      status: "restored", temporaryDeployments: [{ id: "dpl_temp1", url: "https://temp1.vercel.app" }],
    });
    expect(controls.paused).toBe(true);
    expect(controls.aliasDeployment).toBe("dpl_source");
    expect(controls.deployments.has("dpl_temp1")).toBe(false);
  });

  it("restores an expired session from its journal without invoking a Studio turn", async () => {
    const files = fixtureFiles();
    const journalPath = path.join(files.privateDirectory, "session.json");
    const controls = new MemoryControls();
    controls.paused = false;
    controls.nowValue = "2026-12-18T00:00:00.000Z";
    controls.deployments.set("dpl_temp1", {
      id: "dpl_temp1", url: "https://temp1.vercel.app", state: "READY", environment: "preview",
      commitSha, branch, projectId, sessionId,
    });
    controls.aliasDeployment = "dpl_temp1";
    writePrivateJournal(journalPath, {
      version: 1, sessionId, operatorCode: approval.operatorCode, workspaceId: approval.workspaceId,
      locationSlug: approval.locationSlug, commitSha, branch, projectId, teamId, alias,
      sourceDeploymentId: "dpl_source", budgetId: approval.budgetId,
      temporaryDeployments: [{ id: "dpl_temp1", url: "https://temp1.vercel.app" }],
      status: "active", createdAt: "2026-12-17T00:00:00.000Z", updatedAt: "2026-12-17T00:01:00.000Z",
    });
    const lines: string[] = [];
    const code = await runPilotAiSessionCli(["--restore", journalPath], {
      env: envFor(files), log: line => lines.push(line), repositoryRoot: files.repository,
      createControls: () => controls,
    });
    expect(code).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({
      ok: true, mode: "restore", outcome: "restored", journalUpdated: true,
      restore: { restoreVerified: true, removed: ["dpl_temp1"] },
    });
    expect(controls.turnCalled).toBe(false);
    expect(controls.paused).toBe(true);
    expect(controls.aliasDeployment).toBe("dpl_source");
    expect(controls.deployments.has("dpl_temp1")).toBe(false);
    expect(JSON.parse(readFileSync(journalPath, "utf8"))).toMatchObject({ status: "restored" });
  });

  it("keeps a resumeable failed journal when restoration cannot verify retirement", async () => {
    const files = fixtureFiles();
    const journalPath = path.join(files.privateDirectory, "session.json");
    const controls = new MemoryControls();
    controls.paused = false;
    controls.removeFails = true;
    controls.deployments.set("dpl_temp1", {
      id: "dpl_temp1", url: "https://temp1.vercel.app", state: "READY", environment: "preview",
      commitSha, branch, projectId, sessionId,
    });
    controls.aliasDeployment = "dpl_temp1";
    writePrivateJournal(journalPath, {
      version: 1, sessionId, operatorCode: approval.operatorCode, workspaceId: approval.workspaceId,
      locationSlug: approval.locationSlug, commitSha, branch, projectId, teamId, alias,
      sourceDeploymentId: "dpl_source", budgetId: approval.budgetId, temporaryDeployments: [],
      status: "active", createdAt: "2026-12-17T00:00:00.000Z", updatedAt: "2026-12-17T00:01:00.000Z",
    });
    const lines: string[] = [];
    const code = await runPilotAiSessionCli(["--restore", journalPath], {
      env: envFor(files), log: line => lines.push(line), repositoryRoot: files.repository,
      createControls: () => controls,
    });
    expect(code).toBe(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      ok: false, mode: "restore", outcome: "restore_failed", journalUpdated: true,
      restore: { restoreVerified: false, failedRemovals: ["dpl_temp1"] },
    });
    expect(controls.paused).toBe(true);
    expect(controls.aliasDeployment).toBe("dpl_source");
    expect(JSON.parse(readFileSync(journalPath, "utf8"))).toMatchObject({
      status: "restore_failed",
      temporaryDeployments: [{ id: "dpl_temp1", url: "https://temp1.vercel.app" }],
    });
  });
});
