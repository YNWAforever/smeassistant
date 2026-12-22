import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createShellFreeCommandRunner,
  createVercelOperatorEnvironment,
  createVercelSessionControls,
  resolveVercelInvocation,
  type SessionCommandRunner,
} from "./pilot-ai-session-controls";

const teamId = "team_TestTeam123";
const projectId = "prj_TestProject123";
const branch = "codex/studio-reliability-pilot";
const sessionId = "11111111-1111-4111-8111-111111111111";
const approvedSessionId = "66666666-6666-4666-8666-666666666666";
const globals = ["--non-interactive", "--no-color"];
const tempDirectories: string[] = [];

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function deploymentPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: "dpl_candidate",
    url: "candidate.vercel.app",
    readyState: "READY",
    target: null,
    projectId,
    name: "smeassistant",
    meta: { githubCommitSha: "a".repeat(40), githubCommitRef: branch },
    ...overrides,
  };
}

function controlsWith(run: SessionCommandRunner, overrides: Record<string, unknown> = {}) {
  return createVercelSessionControls({
    teamId,
    projectId,
    run,
    now: () => new Date("2026-12-17T00:00:00.000Z"),
    readBudget: async () => ({ count: 7, nextSlot: 8, blocked: false }),
    awaitOperatorTurn: async () => "completed",
    ...overrides,
  });
}

describe("shell-free Vercel command execution", () => {
  it("does not pass local operator guard values to the Vercel CLI environment", () => {
    const input: NodeJS.ProcessEnv = {
      AI_DRAFTS_PAUSED: "true",
      MAIL_PAUSED: "true",
      SCANS_PAUSED: "true",
      STUDIO_PREVIEW_AI_SESSION_ID: "local-session",
      STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS: "1",
      STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS: "6",
      VERCEL_TOKEN: "operator-auth",
      PATH: "test-path",
      NODE_ENV: "test",
    };
    const child = createVercelOperatorEnvironment(input);
    expect(child).toEqual({ VERCEL_TOKEN: "operator-auth", PATH: "test-path", NODE_ENV: "test" });
    expect(input.AI_DRAFTS_PAUSED).toBe("true");
  });

  it("preserves an empty argument, quotes and inherited characters without a shell", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "pilot-session-runner-"));
    tempDirectories.push(directory);
    const fixture = path.join(directory, "argv-fixture.cjs");
    writeFileSync(fixture, [
      "let input = '';",
      "process.stdin.on('data', chunk => { input += chunk; });",
      "process.stdin.on('end', () => process.stdout.write(JSON.stringify({ args: process.argv.slice(2), input })));",
    ].join("\n"));
    const run = createShellFreeCommandRunner({ cwd: directory, timeoutMs: 5_000 });
    const args = ["--value", "", "a\"b c", "%PATH%", "&|<>"];
    const result = await run(process.execPath, [fixture, ...args]);
    expect(JSON.parse(result.stdout)).toEqual({ args, input: "" });
    expect(result.stderr).toBe("");
  });

  it("bounds a hanging command and never exposes child output in the error", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "pilot-session-runner-"));
    tempDirectories.push(directory);
    const fixture = path.join(directory, "hang.cjs");
    writeFileSync(fixture, "console.error('private_child_material'); setTimeout(() => {}, 10000);");
    const run = createShellFreeCommandRunner({ cwd: directory, timeoutMs: 100 });
    const started = Date.now();
    await expect(run(process.execPath, [fixture])).rejects.toThrow("vercel_command_timeout");
    expect(Date.now() - started).toBeLessThan(3_000);
    await expect(run(process.execPath, [fixture])).rejects.not.toThrow("private_child_material");
  });

  it("maps Windows batch shims to the Node CLI and refuses an unmapped shell wrapper", () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "pilot-session-runner-"));
    tempDirectories.push(directory);
    const shim = path.join(directory, "vercel.cmd");
    writeFileSync(shim, "@echo off");
    expect(() => resolveVercelInvocation({ binary: shim, platform: "win32" }))
      .toThrow("shell_free_vercel_cli_required");
    mkdirSync(path.join(directory, "node_modules", "vercel", "dist"), { recursive: true });
    const cli = path.join(directory, "node_modules", "vercel", "dist", "vc.js");
    writeFileSync(cli, "");
    expect(resolveVercelInvocation({ binary: shim, platform: "win32", processExecPath: process.execPath }))
      .toEqual({ command: process.execPath, prefixArgs: [cli] });
  });
});

describe("validated Vercel Preview session adapter", () => {
  const envFixtures = [
    { id: "env_ai", key: "AI_DRAFTS_PAUSED", target: ["preview"], gitBranch: branch },
    { id: "env_session", key: "STUDIO_PREVIEW_AI_SESSION_ID", target: ["preview"], gitBranch: branch },
    { id: "env_cap", key: "STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS", target: ["preview"], gitBranch: branch },
  ];
  const environmentRunner = () => {
    const writes: string[] = [];
    const run = vi.fn<SessionCommandRunner>(async (_command, args) => {
      if (args[1]?.startsWith("/v9/projects/") && args[1].includes("/env?")) {
        return { stdout: JSON.stringify({ envs: envFixtures }), stderr: "" };
      }
      const match = args[1]?.match(/\/env\/(env_[a-z]+)\?/);
      const entry = envFixtures.find(item => item.id === match?.[1]);
      if (!entry) throw new Error("unexpected_api_call");
      const inputIndex = args.indexOf("--input");
      if (inputIndex < 0) throw new Error("missing_json_input");
      const payload = JSON.parse(readFileSync(args[inputIndex + 1], "utf8")) as { value: string };
      writes.push(payload.value);
      return {
        stdout: JSON.stringify({
          id: entry.id, key: entry.key, target: ["preview"], gitBranch: branch, value: payload.value,
        }),
        stderr: "",
      };
    });
    return Object.assign(run, { writes });
  };

  it("writes only true or the approved fail-closed empty off value through the existing environment ID", async () => {
    const run = environmentRunner();
    const controls = controlsWith(run);
    await controls.setAiPause(false);
    await controls.setAiPause(true);
    expect(run.mock.calls[0][1]).toEqual([
      "api", `/v9/projects/${projectId}/env?teamId=${teamId}`, "--raw", ...globals,
    ]);
    expect(run.mock.calls[1][1].slice(0, 5)).toEqual([
      "api", `/v9/projects/${projectId}/env/env_ai?teamId=${teamId}`, "-X", "PATCH", "--input",
    ]);
    expect(run.mock.calls[1][1].slice(6)).toEqual(["--raw", ...globals]);
    expect(run.mock.calls[2][1].slice(0, 5)).toEqual([
      "api", `/v9/projects/${projectId}/env/env_ai?teamId=${teamId}`, "-X", "PATCH", "--input",
    ]);
    expect(run.writes).toEqual(["", "true"]);
    expect(run.mock.calls.flatMap(call => call[1])).not.toContain("env");
  });

  it("reads effective branch controls from the Vercel environment wrapper without exposing other secrets", async () => {
    const run: SessionCommandRunner = vi.fn(async (command, args) => {
      expect(command).toBe("vercel");
      expect(args).toContain("preview");
      expect(args).toContain(branch);
      return {
        stdout: 'Retrieving project…\n__PILOT_AI_SESSION_CONTROLS__{"ai":"true","mail":"true","scans":"true","sessionId":"66666666-6666-4666-8666-666666666666","sessionMaxReservations":"3"}',
        stderr: "",
      };
    });
    const controls = controlsWith(run);
    await expect(controls.getBranchControls()).resolves.toEqual({
      ai: "true", mail: "true", scans: "true", sessionId: approvedSessionId, sessionMaxReservations: "3",
    });
    const args = (run as ReturnType<typeof vi.fn>).mock.calls[0][1] as string[];
    expect(args.slice(0, 6)).toEqual(["env", "run", "--environment", "preview", "--git-branch", branch]);
    expect(args).toContain("--scope");
    expect(args).toContain("--non-interactive");
    expect(args.indexOf("--")).toBeLessThan(args.indexOf("node"));
    expect(args.join(" ")).toContain("STUDIO_PREVIEW_AI_SESSION_ID");
    expect(args.join(" ")).toContain("STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS");
    expect(args.join(" ")).toContain("primaryKeyPresent");
    expect(args.join(" ")).not.toContain("console.log(process.env");
  });

  it("reads secret-free operator metadata for the control plane without exposing credential values", async () => {
    const run: SessionCommandRunner = vi.fn(async () => ({
      stdout: '__PILOT_AI_SESSION_CONTROLS__{"ai":"true","mail":"true","scans":"true","sessionId":"66666666-6666-4666-8666-666666666666","sessionMaxReservations":"3","budgetId":"pilot","model":"deepseek-v4.1-flash","baseUrl":"https://opencode.ai/inference/go/v1","keySlot":"standby","primaryKeyPresent":true,"standbyKeyPresent":true,"ownerMaxReservations":"6","workspaceIds":"11111111-1111-4111-8111-111111111111"}',
      stderr: "",
    }));
    await expect(controlsWith(run).getBranchControls()).resolves.toMatchObject({
      budgetId: "pilot", keySlot: "standby", primaryKeyPresent: true, standbyKeyPresent: true,
      ownerMaxReservations: "6", model: "deepseek-v4.1-flash",
    });
  });

  it("configures only a valid approved session ID and one-to-three reservation cap on the Preview branch", async () => {
    const run = environmentRunner();
    const controls = controlsWith(run);
    await controls.setReservationSession(approvedSessionId.toUpperCase(), 3);
    expect(run.mock.calls[0][1]).toEqual([
      "api", `/v9/projects/${projectId}/env?teamId=${teamId}`, "--raw", ...globals,
    ]);
    expect(run.mock.calls[1][1].slice(0, 5)).toEqual([
      "api", `/v9/projects/${projectId}/env/env_session?teamId=${teamId}`, "-X", "PATCH", "--input",
    ]);
    expect(run.mock.calls[2][1]).toEqual([
      "api", `/v9/projects/${projectId}/env?teamId=${teamId}`, "--raw", ...globals,
    ]);
    expect(run.mock.calls[3][1].slice(0, 5)).toEqual([
      "api", `/v9/projects/${projectId}/env/env_cap?teamId=${teamId}`, "-X", "PATCH", "--input",
    ]);
    expect(run.writes).toEqual([approvedSessionId, "3"]);
    await expect(controls.setReservationSession("not-a-session", 3)).rejects.toThrow("invalid_session_configuration");
    await expect(controls.setReservationSession(approvedSessionId, 4)).rejects.toThrow("invalid_session_configuration");
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("refuses to update a control unless exactly one branch Preview binding matches", async () => {
    const run = vi.fn<SessionCommandRunner>(async () => ({
      stdout: JSON.stringify({ envs: [
        ...envFixtures,
        { id: "env_ai_duplicate", key: "AI_DRAFTS_PAUSED", target: ["preview"], gitBranch: branch },
      ] }),
      stderr: "",
    }));
    await expect(controlsWith(run).setAiPause(false)).rejects.toThrow("invalid_environment_binding");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("fails closed on malformed branch control output", async () => {
    const controls = controlsWith(async () => ({ stdout: "no marker", stderr: "" }));
    await expect(controls.getBranchControls()).rejects.toThrow("branch_controls_unavailable");
  });

  it("maps a Preview deployment response only for the pinned project and exact candidate metadata", async () => {
    const run = vi.fn<SessionCommandRunner>(async () => ({
      stdout: JSON.stringify(deploymentPayload({
        meta: { githubCommitSha: "a".repeat(40), githubCommitRef: branch, pilotSessionId: sessionId },
      })),
      stderr: "",
    }));
    const controls = controlsWith(run);
    await expect(controls.getDeployment("dpl_candidate")).resolves.toEqual({
      id: "dpl_candidate", url: "https://candidate.vercel.app", state: "READY", environment: "preview",
      commitSha: "a".repeat(40), branch, projectId, sessionId, name: "smeassistant",
    });
    expect(run.mock.calls[0][1]).toEqual([
      "api", "/v13/deployments/dpl_candidate?withGitRepoInfo=true", "--scope", teamId, ...globals,
    ]);
  });

  it("rejects deployment responses from a different Vercel project", async () => {
    const controls = controlsWith(async () => ({
      stdout: JSON.stringify(deploymentPayload({ projectId: "prj_elsewhere" })),
      stderr: "",
    }));
    await expect(controls.getDeployment("dpl_candidate")).rejects.toThrow("invalid_deployment_response");
  });

  it("creates a tagged temporary redeploy and confirms its exact project, commit and session", async () => {
    const calls: string[][] = [];
    const run: SessionCommandRunner = vi.fn(async (_command, args) => {
      calls.push(args);
      if (args[0] === "api" && args[1] === "/v13/deployments/dpl_source?withGitRepoInfo=true") {
        return { stdout: JSON.stringify(deploymentPayload({
          id: "dpl_source", url: "source.vercel.app",
          meta: { githubCommitSha: "a".repeat(40), githubCommitRef: branch },
          gitSource: { type: "github", repoId: 123456, ref: branch, sha: "a".repeat(40) },
        })), stderr: "" };
      }
      if (args[0] === "api" && args[1] === "/v13/deployments?forceNew=1") {
        return { stdout: JSON.stringify({ id: "dpl_temp", url: "temp.vercel.app", projectId }), stderr: "" };
      }
      if (args[0] === "api" && args[1] === "/v13/deployments/dpl_temp?withGitRepoInfo=true") {
        return { stdout: JSON.stringify(deploymentPayload({
          id: "dpl_temp", url: "temp.vercel.app", readyState: "BUILDING",
          meta: { githubCommitSha: "a".repeat(40), githubCommitRef: branch, pilotSessionId: sessionId },
          gitSource: { type: "github", repoId: 123456, ref: branch, sha: "a".repeat(40) },
        })), stderr: "" };
      }
      throw new Error("unexpected_call");
    });
    const result = await controlsWith(run).redeploy("dpl_source", sessionId);
    expect(result).toMatchObject({
      id: "dpl_temp", url: "https://temp.vercel.app", state: "BUILDING", projectId, sessionId,
      branch, commitSha: "a".repeat(40),
    });
    const createCall = calls.find(args => args[1] === "/v13/deployments?forceNew=1")!;
    expect(createCall.slice(0, 4)).toEqual(["api", "/v13/deployments?forceNew=1", "-X", "POST"]);
    expect(createCall).toContain("name=smeassistant");
    expect(createCall).toContain(`project=${projectId}`);
    expect(createCall).toContain(`gitSource=${JSON.stringify({
      type: "github", repoId: "123456", ref: branch, sha: "a".repeat(40),
    })}`);
    expect(createCall).toContain(`meta=${JSON.stringify({ pilotSessionId: sessionId })}`);
    expect(createCall).toContain("--non-interactive");
  });

  it("refuses to create a fresh deployment when the source has no exact GitHub commit identity", async () => {
    const run: SessionCommandRunner = vi.fn(async () => ({
      stdout: JSON.stringify(deploymentPayload({
        id: "dpl_source", url: "source.vercel.app",
        meta: { githubCommitSha: "a".repeat(40), githubCommitRef: branch },
      })),
      stderr: "",
    }));
    await expect(controlsWith(run).redeploy("dpl_source", sessionId))
      .rejects.toThrow("invalid_source_deployment");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("lists only exact session-tagged deployments and fails closed on truncated or foreign results", async () => {
    const run = vi.fn<SessionCommandRunner>(async () => ({
      stdout: JSON.stringify({
        deployments: [deploymentPayload({
          id: "dpl_temp", url: "temp.vercel.app",
          meta: { githubCommitSha: "a".repeat(40), githubCommitRef: branch, pilotSessionId: sessionId },
        })],
        pagination: { next: null },
      }),
      stderr: "",
    }));
    const controls = controlsWith(run);
    await expect(controls.listSessionDeployments(sessionId)).resolves.toHaveLength(1);
    const endpoint = (run as ReturnType<typeof vi.fn>).mock.calls[0][1][1] as string;
    expect(endpoint).toContain("projectId=prj_TestProject123");
    expect(endpoint).toContain("meta-pilotSessionId=11111111-1111-4111-8111-111111111111");

    const truncated = controlsWith(async () => ({
      stdout: JSON.stringify({ deployments: [], pagination: { next: 123 } }), stderr: "",
    }));
    await expect(truncated.listSessionDeployments(sessionId)).rejects.toThrow("deployment_list_truncated");

    const foreign = controlsWith(async () => ({
      stdout: JSON.stringify({
        deployments: [deploymentPayload({
          meta: { githubCommitSha: "a".repeat(40), githubCommitRef: branch, pilotSessionId: "33333333-3333-4333-8333-333333333333" },
        })],
      }),
      stderr: "",
    }));
    await expect(foreign.listSessionDeployments(sessionId)).rejects.toThrow("invalid_session_deployment");
  });

  it("formats JSON alias inspection, alias moves and confirmed removal with the pinned scope", async () => {
    const calls: string[][] = [];
    const run: SessionCommandRunner = vi.fn(async (_command, args) => {
      calls.push(args);
      if (args[0] === "inspect") return { stdout: JSON.stringify(deploymentPayload()), stderr: "" };
      return { stdout: "", stderr: "" };
    });
    const controls = controlsWith(run);
    await expect(controls.getAlias("alias.vercel.app")).resolves.toEqual({ deploymentId: "dpl_candidate" });
    await controls.setAlias("alias.vercel.app", "dpl_candidate");
    await controls.removeDeployment("dpl_candidate");
    expect(calls).toEqual([
      ["inspect", "alias.vercel.app", "--format=json", "--scope", teamId, ...globals],
      ["alias", "set", "dpl_candidate", "alias.vercel.app", "--scope", teamId, ...globals],
      ["remove", "dpl_candidate", "--yes", "--scope", teamId, ...globals],
    ]);
  });

  it("verifies SSO protection and temporary URL retirement with bounded probes", async () => {
    const redirect = new Response(null, {
      status: 302, headers: { location: "https://vercel.com/sso-api?url=https%3A%2F%2Falias.vercel.app" },
    });
    const fetchImpl = vi.fn(async () => redirect);
    const controls = controlsWith(async () => ({ stdout: "", stderr: "" }), { fetchImpl, probeTimeoutMs: 100 });
    await expect(controls.probeProtected("alias.vercel.app")).resolves.toBe(true);
    await expect(controls.probeTemporaryRetired({ id: "dpl_temp", url: "https://temp.vercel.app" })).resolves.toBe(false);

    const retired = controlsWith(async () => ({ stdout: "", stderr: "" }), {
      fetchImpl: async () => new Response(null, { status: 404 }),
    });
    await expect(retired.probeTemporaryRetired({ id: "dpl_temp", url: "https://temp.vercel.app" })).resolves.toBe(true);

    const wrongRedirect = controlsWith(async () => ({ stdout: "", stderr: "" }), {
      fetchImpl: async () => new Response(null, { status: 302, headers: { location: "https://example.test/sso-api" } }),
    });
    await expect(wrongRedirect.probeProtected("alias.vercel.app")).resolves.toBe(false);

    const hanging = controlsWith(async () => ({ stdout: "", stderr: "" }), {
      fetchImpl: () => new Promise<Response>(() => {}),
      probeTimeoutMs: 100,
    });
    const started = Date.now();
    await expect(hanging.probeProtected("alias.vercel.app")).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("passes the approved workspace to the read-only budget reader without changing the snapshot", async () => {
    const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const snapshot = { count: 9, nextSlot: 10, blocked: false, ownerReservations: 4 };
    const readBudget = vi.fn(async () => snapshot);
    const controls = controlsWith(async () => ({ stdout: "", stderr: "" }), { readBudget });
    await expect(controls.getBudget("studio-preview-ai:test-pilot", workspaceId)).resolves.toEqual(snapshot);
    expect(readBudget).toHaveBeenCalledExactlyOnceWith("studio-preview-ai:test-pilot", workspaceId);
  });

  it("rejects malformed configuration and enables the atomic cap after Task 5", async () => {
    expect(() => createVercelSessionControls({
      teamId: "bad", projectId, run: async () => ({ stdout: "", stderr: "" }),
      readBudget: async () => ({ count: 0, nextSlot: 1, blocked: false }),
    })).toThrow("invalid_session_configuration");
    const controls = controlsWith(async () => ({ stdout: "", stderr: "" }));
    expect(controls.supportsAtomicReservationCap).toBe(true);
  });

  it("converts adapter failures to fixed codes without leaking raw provider or credential material", async () => {
    const controls = controlsWith(async () => {
      throw new Error("OPENCODE_API_KEY=sentinel-provider-value");
    });
    await expect(controls.getDeployment("dpl_candidate")).rejects.toThrow("vercel_command_failed");
    try {
      await controls.getDeployment("dpl_candidate");
    } catch (error) {
      expect(String(error)).not.toContain("sentinel-provider-value");
      expect(String(error)).not.toContain("OPENCODE_API_KEY");
    }
  });
});
