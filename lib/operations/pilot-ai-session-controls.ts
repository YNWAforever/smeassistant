import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  encodePilotAiControl,
  type PilotAiSessionBranchControls,
  type PilotAiDeployment,
  type PilotAiJournalDeployment,
  type PilotAiSessionBudget,
  type PilotAiSessionControls,
} from "./pilot-ai-session";
import { PILOT_AI_BRANCH, PILOT_AI_MAX_SESSION_RESERVATIONS } from "@/lib/studio/pilot-ai";

export interface SessionCommandResult {
  stdout: string;
  stderr: string;
}

export type SessionCommandRunner = (command: string, args: string[]) => Promise<SessionCommandResult>;

export interface VercelSessionControlsOptions {
  teamId: string;
  projectId: string;
  run?: SessionCommandRunner;
  binary?: string;
  cliScript?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  commandTimeoutMs?: number;
  probeTimeoutMs?: number;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  readBudget: (bucketKey: string, workspaceId: string) => Promise<PilotAiSessionBudget>;
  awaitOperatorTurn?: PilotAiSessionControls["awaitOperatorTurn"];
  log?: PilotAiSessionControls["log"];
  writeJournal?: PilotAiSessionControls["writeJournal"];
}

export interface ShellFreeRunnerOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  processExecPath?: string;
}

const TEAM_RE = /^team_[a-zA-Z0-9_-]{3,200}$/;
const DEPLOYMENT_RE = /^dpl_[a-zA-Z0-9_-]{3,200}$/;
const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SHA40_RE = /^[0-9a-f]{40}$/i;
const REPO_ID_RE = /^[0-9]{1,40}$/;
const GIT_REF_RE = /^[0-9A-Za-z._/-]{1,200}$/;
const PROJECT_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,100}$/i;
const DEPLOYMENT_HOST_RE = /^[a-z0-9-]+\.vercel\.app$/i;
const CONTROL_MARKER = "__PILOT_AI_SESSION_CONTROLS__";
const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const DEFAULT_PROBE_TIMEOUT_MS = 10_000;
const MAX_COMMAND_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_JSON_OUTPUT_BYTES = 4 * 1024 * 1024;

function boundedInt(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  return Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) <= maximum
    ? value as number
    : fallback;
}

function isFile(candidate: string): boolean {
  try { return statSync(candidate).isFile(); } catch { return false; }
}

function requireScriptFile(candidate: string): string {
  const resolved = path.resolve(candidate);
  if (!path.isAbsolute(candidate) || !isFile(resolved)) throw new Error("vercel_cli_unavailable");
  return resolved;
}

function cliCandidates(env: Record<string, string | undefined>, platform: NodeJS.Platform): string[] {
  const candidates: string[] = [];
  if (platform === "win32" && env.APPDATA) {
    candidates.push(path.join(env.APPDATA, "npm", "node_modules", "vercel", "dist", "vc.js"));
  }
  for (const entry of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    if (!entry) continue;
    candidates.push(path.join(entry, "node_modules", "vercel", "dist", "vc.js"));
    candidates.push(path.resolve(entry, "..", "lib", "node_modules", "vercel", "dist", "vc.js"));
  }
  if (platform !== "win32" && env.HOME) {
    candidates.push(path.join(env.HOME, ".npm-global", "lib", "node_modules", "vercel", "dist", "vc.js"));
  }
  candidates.push("/usr/local/lib/node_modules/vercel/dist/vc.js", "/usr/lib/node_modules/vercel/dist/vc.js");
  return candidates;
}

/**
 * Resolve either the installed Vercel CLI JavaScript entrypoint or a native
 * executable. Windows batch shims are deliberately rejected or mapped to their
 * Node entrypoint so no command ever goes through a shell.
 */
export function resolveVercelInvocation(options: {
  binary?: string;
  cliScript?: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  processExecPath?: string;
} = {}): { command: string; prefixArgs: string[] } {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const node = options.processExecPath ?? process.execPath;
  const explicitScript = options.cliScript ?? env.PILOT_AI_SESSION_VERCEL_CLI;
  if (explicitScript) {
    return { command: node, prefixArgs: [requireScriptFile(explicitScript)] };
  }

  const binary = options.binary ?? env.PILOT_AI_SESSION_VERCEL_BIN;
  if (binary) {
    if (/\.(?:js|cjs|mjs)$/i.test(binary)) {
      return { command: node, prefixArgs: [requireScriptFile(binary)] };
    }
    if (/\.(?:cmd|bat)$/i.test(binary)) {
      const sibling = path.resolve(path.dirname(binary), "node_modules", "vercel", "dist", "vc.js");
      if (isFile(sibling)) return { command: node, prefixArgs: [sibling] };
      throw new Error("shell_free_vercel_cli_required");
    }
    return { command: binary, prefixArgs: [] };
  }

  try {
    const local = requireByModule().resolve("vercel/dist/vc.js");
    if (isFile(local)) return { command: node, prefixArgs: [local] };
  } catch { /* fall through to global installation discovery */ }
  for (const candidate of cliCandidates(env, platform)) {
    if (isFile(candidate)) return { command: node, prefixArgs: [candidate] };
  }
  if (platform === "win32") throw new Error("vercel_cli_unavailable");
  return { command: "vercel", prefixArgs: [] };
}

function requireByModule(): NodeRequire {
  return createRequire(import.meta.url);
}

/**
 * Execute a file with an argument vector and shell disabled. Stdin is ignored
 * (immediate EOF), empty arguments remain distinct, and timeout/output failures
 * never expose raw child output.
 */
export function createShellFreeCommandRunner(options: ShellFreeRunnerOptions = {}): SessionCommandRunner {
  const timeoutMs = boundedInt(options.timeoutMs, DEFAULT_COMMAND_TIMEOUT_MS, 100, 120_000);
  return (command, args) => new Promise<SessionCommandResult>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let outputBytes = 0;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let child: ReturnType<typeof spawn>;
    const finish = (error: Error | null, result?: SessionCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (error) reject(error); else resolve(result!);
    };
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      reject(new Error("vercel_command_failed"));
      return;
    }
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* timeout is still enforced */ }
      fallbackTimer = setTimeout(() => finish(new Error("vercel_command_timeout")), 1_000);
      fallbackTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
    const collect = (target: Buffer[]) => (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      outputBytes += bytes.length;
      if (outputBytes > MAX_COMMAND_OUTPUT_BYTES) {
        try { child.kill(); } catch { /* limit is still enforced */ }
        finish(new Error("vercel_command_output_limit"));
        return;
      }
      target.push(bytes);
    };
    child.stdout?.on("data", collect(stdout));
    child.stderr?.on("data", collect(stderr));
    child.once("error", () => finish(new Error("vercel_command_failed")));
    child.once("close", code => {
      if (timedOut) {
        finish(new Error("vercel_command_timeout"));
        return;
      }
      if (code !== 0) {
        finish(new Error("vercel_command_failed"));
        return;
      }
      finish(null, { stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
  });
}

const OPERATOR_CONTROL_NAMES = [
  "AI_DRAFTS_PAUSED",
  "MAIL_PAUSED",
  "SCANS_PAUSED",
  "STUDIO_PREVIEW_AI_SESSION_ID",
  "STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS",
  "STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS",
] as const;

/** Do not let the operator's local guard masks override `vercel env run` read-back. */
export function createVercelOperatorEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const childEnv = { ...env };
  for (const name of OPERATOR_CONTROL_NAMES) delete childEnv[name];
  return childEnv;
}

function createDefaultVercelRunner(options: VercelSessionControlsOptions): SessionCommandRunner {
  const childEnv = createVercelOperatorEnvironment(options.env);
  const invocation = resolveVercelInvocation({
    binary: options.binary,
    cliScript: options.cliScript,
    env: childEnv,
  });
  const execute = createShellFreeCommandRunner({
    cwd: options.cwd,
    env: childEnv,
    timeoutMs: options.commandTimeoutMs,
  });
  return (_command, args) => execute(invocation.command, [...invocation.prefixArgs, ...args]);
}

function parseJsonOutput(stdout: string): unknown {
  const text = stdout.trim();
  if (!text || Buffer.byteLength(text, "utf8") > MAX_JSON_OUTPUT_BYTES) throw new Error("invalid_vercel_response");
  const starts: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    if ((text[index] === "{" || text[index] === "[") && (index === 0 || text[index - 1] === "\n")) {
      starts.push(index);
    }
  }
  const firstStructure = text.search(/[\[{]/);
  if (firstStructure >= 0 && !starts.includes(firstStructure)) starts.push(firstStructure);
  for (const start of starts) {
    try { return JSON.parse(text.slice(start)); } catch { /* try the next structured line */ }
  }
  throw new Error("invalid_vercel_response");
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_vercel_response");
  return value as Record<string, unknown>;
}

function normalizeDeploymentUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw || raw.length > 300) throw new Error("invalid_deployment_response");
  const value = raw.startsWith("https://") ? raw : `https://${raw.replace(/^\/+/, "")}`;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port
        || url.pathname !== "/" || url.search || url.hash || !DEPLOYMENT_HOST_RE.test(url.hostname)) {
      throw new Error("invalid_deployment_response");
    }
    return url.origin;
  } catch {
    throw new Error("invalid_deployment_response");
  }
}

function parseGitSource(raw: unknown, commitSha: string | null): PilotAiDeployment["gitSource"] {
  if (raw === undefined || raw === null) return undefined;
  const git = asObject(raw);
  const repoId = typeof git.repoId === "string"
    ? git.repoId
    : typeof git.repoId === "number" && Number.isSafeInteger(git.repoId) ? String(git.repoId) : "";
  const ref = typeof git.ref === "string" ? git.ref : "";
  const sha = typeof git.sha === "string" && git.sha ? git.sha : commitSha ?? "";
  if (git.type !== "github" || !REPO_ID_RE.test(repoId) || !GIT_REF_RE.test(ref)
      || !SHA40_RE.test(sha) || !commitSha || sha.toLowerCase() !== commitSha.toLowerCase()) {
    throw new Error("invalid_deployment_response");
  }
  return { type: "github", repoId, ref, sha: sha.toLowerCase() };
}

function parseDeployment(rawValue: unknown, expectedProjectId: string): PilotAiDeployment {
  const raw = asObject(rawValue);
  if (typeof raw.id !== "string" || !DEPLOYMENT_RE.test(raw.id)
      || typeof raw.projectId !== "string" || raw.projectId !== expectedProjectId) {
    throw new Error("invalid_deployment_response");
  }
  const meta = raw.meta && typeof raw.meta === "object" && !Array.isArray(raw.meta)
    ? raw.meta as Record<string, unknown>
    : {};
  const target = typeof raw.target === "string" ? raw.target : null;
  const environment = target === null || target === "preview" ? "preview"
    : target === "production" ? "production"
      : target === "development" ? "development" : "other";
  const state = typeof raw.readyState === "string" ? raw.readyState
    : typeof raw.state === "string" ? raw.state : "UNKNOWN";
  const sessionId = typeof meta.pilotSessionId === "string" ? meta.pilotSessionId : undefined;
  const name = typeof raw.name === "string" && PROJECT_NAME_RE.test(raw.name) ? raw.name : undefined;
  const commitSha = typeof meta.githubCommitSha === "string" ? meta.githubCommitSha : null;
  const gitSource = parseGitSource(raw.gitSource, commitSha);
  return {
    id: raw.id,
    url: normalizeDeploymentUrl(raw.url),
    state,
    environment,
    commitSha,
    branch: typeof meta.githubCommitRef === "string" ? meta.githubCommitRef : null,
    projectId: raw.projectId,
    ...(sessionId ? { sessionId } : {}),
    ...(name ? { name } : {}),
    ...(gitSource ? { gitSource } : {}),
  };
}

function parseCreatedDeployment(rawValue: unknown, expectedProjectId: string): { id: string; url: string; projectId?: string } {
  const raw = asObject(rawValue);
  if (typeof raw.id !== "string" || !DEPLOYMENT_RE.test(raw.id)) throw new Error("invalid_deployment_response");
  if (raw.projectId !== undefined && raw.projectId !== expectedProjectId) throw new Error("deployment_project_mismatch");
  return {
    id: raw.id,
    url: normalizeDeploymentUrl(raw.url),
    ...(typeof raw.projectId === "string" ? { projectId: raw.projectId } : {}),
  };
}

function parseBranchControls(stdout: string): PilotAiSessionBranchControls {
  const index = stdout.lastIndexOf(CONTROL_MARKER);
  if (index < 0) throw new Error("branch_controls_unavailable");
  const match = stdout.slice(index + CONTROL_MARKER.length).match(/^\{[^{}]*\}/);
  if (!match) throw new Error("branch_controls_unavailable");
  const value: unknown = JSON.parse(match[0]);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("branch_controls_unavailable");
  const record = value as Record<string, unknown>;
  const read = (key: string): string | undefined => {
    const raw = record[key];
    if (raw === null || raw === undefined) return undefined;
    if (typeof raw !== "string") throw new Error("branch_controls_unavailable");
    return raw;
  };
  const readBoolean = (key: string): boolean | undefined => {
    const raw = record[key];
    if (raw === null || raw === undefined) return undefined;
    if (typeof raw !== "boolean") throw new Error("branch_controls_unavailable");
    return raw;
  };
  return {
    ai: read("ai"),
    mail: read("mail"),
    scans: read("scans"),
    sessionId: read("sessionId"),
    sessionMaxReservations: read("sessionMaxReservations"),
    ...(read("budgetId") !== undefined ? { budgetId: read("budgetId") } : {}),
    ...(read("model") !== undefined ? { model: read("model") } : {}),
    ...(read("baseUrl") !== undefined ? { baseUrl: read("baseUrl") } : {}),
    ...(read("keySlot") !== undefined ? { keySlot: read("keySlot") } : {}),
    ...(readBoolean("primaryKeyPresent") !== undefined ? { primaryKeyPresent: readBoolean("primaryKeyPresent") } : {}),
    ...(readBoolean("standbyKeyPresent") !== undefined ? { standbyKeyPresent: readBoolean("standbyKeyPresent") } : {}),
    ...(read("ownerMaxReservations") !== undefined ? { ownerMaxReservations: read("ownerMaxReservations") } : {}),
    ...(read("workspaceIds") !== undefined ? { workspaceIds: read("workspaceIds") } : {}),
  };
}

async function fetchBounded(
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("probe_timeout"));
    }, timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => fetchImpl(input, { ...init, signal: controller.signal })),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function awaitInteractivePilotTurn(input: { alias: string; deadline: Date }): Promise<"completed" | "deadline" | "interrupted"> {
  if (!process.stdin.isTTY) throw new Error("interactive_tty_required");
  const line = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => {
    let finished = false;
    const finish = (result: "completed" | "deadline" | "interrupted") => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", interrupt);
      line.close();
      resolve(result);
    };
    const interrupt = () => finish("interrupted");
    const delay = Math.min(2_147_483_647, Math.max(0, input.deadline.getTime() - Date.now()));
    const timer = setTimeout(() => finish("deadline"), delay);
    timer.unref?.();
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    line.once("close", () => {
      if (!finished) finish("interrupted");
    });
    line.question(
      `\nApproved session is active at https://${input.alias}. Complete the single approved Studio turn, then press Enter to restore pause. Automatic restore deadline: ${input.deadline.toISOString()}. `,
      () => finish("completed"),
    );
  });
}

/**
 * Restricted operator adapter using the already authenticated Vercel CLI and
 * a caller-owned read-only budget reader. No credential or provider key is
 * accepted as an argument or included in output.
 */
export function createVercelSessionControls(options: VercelSessionControlsOptions): PilotAiSessionControls {
  if (!TEAM_RE.test(options.teamId) || !/^prj_[a-zA-Z0-9_-]{3,200}$/.test(options.projectId)) {
    throw new Error("invalid_session_configuration");
  }
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const pollMs = boundedInt(options.pollMs, 5_000, 1, 60_000);
  const commandTimeoutMs = boundedInt(options.commandTimeoutMs, DEFAULT_COMMAND_TIMEOUT_MS, 100, 120_000);
  const probeTimeoutMs = boundedInt(options.probeTimeoutMs, DEFAULT_PROBE_TIMEOUT_MS, 100, 60_000);
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const baseRunner = options.run ?? createDefaultVercelRunner(options);
  const scope = ["--scope", options.teamId];
  const globals = ["--non-interactive", "--no-color"];

  async function run(args: string[]): Promise<SessionCommandResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("vercel_command_timeout")), commandTimeoutMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([
        Promise.resolve().then(() => baseRunner(options.binary ?? "vercel", args)),
        timeout,
      ]);
    } catch {
      throw new Error("vercel_command_failed");
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const environmentIds = new Map<string, string>();

  /**
   * Update the existing branch Preview entry by ID with an explicit JSON
   * request body. The CLI `env update` and `-f value=` forms silently leave
   * an empty value unchanged, which would make pause restoration a no-op.
   */
  async function updateBranchPreviewValue(key: string, value: string): Promise<void> {
    let id = environmentIds.get(key);
    if (!id) {
      const listed = await run([
        "api", `/v9/projects/${options.projectId}/env?teamId=${options.teamId}`,
        "--raw", ...globals,
      ]);
      const payload = asObject(parseJsonOutput(listed.stdout));
      const entries = Array.isArray(payload.envs) ? payload.envs : [];
      const matched = entries
        .map(asObject)
        .filter(entry => entry.key === key
          && typeof entry.gitBranch === "string" && entry.gitBranch === PILOT_AI_BRANCH
          && Array.isArray(entry.target) && entry.target.length === 1 && entry.target[0] === "preview");
      if (matched.length !== 1 || typeof matched[0].id !== "string"
          || !/^[\w-]{1,200}$/.test(matched[0].id)) {
        throw new Error("invalid_environment_binding");
      }
      id = matched[0].id;
      environmentIds.set(key, id);
    }
    const directory = mkdtempSync(path.join(tmpdir(), "sme-vercel-env-"));
    let updated: SessionCommandResult;
    try {
      const input = path.join(directory, "payload.json");
      writeFileSync(input, JSON.stringify({ value }), { encoding: "utf8", mode: 0o600 });
      updated = await run([
        "api", `/v9/projects/${options.projectId}/env/${id}?teamId=${options.teamId}`,
        "-X", "PATCH", "--input", input, "--raw", ...globals,
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    const record = asObject(parseJsonOutput(updated.stdout));
    if (record.key !== key || typeof record.gitBranch !== "string" || record.gitBranch !== PILOT_AI_BRANCH
        || !Array.isArray(record.target) || record.target.length !== 1 || record.target[0] !== "preview") {
      throw new Error("invalid_environment_update_response");
    }
  }

  async function getDeployment(reference: string): Promise<PilotAiDeployment> {
    if (!reference || reference.length > 300 || /[\/?#\s]/.test(reference)) {
      throw new Error("invalid_deployment_reference");
    }
    const result = await run([
      "api", `/v13/deployments/${encodeURIComponent(reference)}?withGitRepoInfo=true`,
      ...scope, ...globals,
    ]);
    return parseDeployment(parseJsonOutput(result.stdout), options.projectId);
  }

  return {
    supportsAtomicReservationCap: true,
    now,
    sleep,
    ...(options.log ? { log: options.log } : {}),
    ...(options.writeJournal ? { writeJournal: options.writeJournal } : {}),
    async getBranchControls() {
      const script = `process.stdout.write(${JSON.stringify(CONTROL_MARKER)}+JSON.stringify({ai:process.env.AI_DRAFTS_PAUSED??null,mail:process.env.MAIL_PAUSED??null,scans:process.env.SCANS_PAUSED??null,sessionId:process.env.STUDIO_PREVIEW_AI_SESSION_ID??null,sessionMaxReservations:process.env.STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS??null,budgetId:process.env.STUDIO_PREVIEW_AI_BUDGET_ID??null,model:process.env.LLM_MODEL??null,baseUrl:process.env.LLM_BASE_URL??null,keySlot:process.env.STUDIO_PREVIEW_OPENCODE_KEY_SLOT??null,primaryKeyPresent:Object.prototype.hasOwnProperty.call(process.env,"OPENCODE_API_KEY"),standbyKeyPresent:Object.prototype.hasOwnProperty.call(process.env,"STUDIO_PREVIEW_OPENCODE_STANDBY_API_KEY"),ownerMaxReservations:process.env.STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS??null,workspaceIds:process.env.STUDIO_CAMPAIGN_WORKSPACE_IDS??null}))`;
      const result = await run([
        "env", "run", "--environment", "preview", "--git-branch", PILOT_AI_BRANCH,
        ...scope, ...globals,
        "--", "node", "-e", script,
      ]);
      return parseBranchControls(result.stdout);
    },
    async setReservationSession(sessionId, maxReservations) {
      const normalized = sessionId.toLowerCase();
      if (!UUID_RE.test(normalized) || !Number.isInteger(maxReservations)
          || maxReservations < 1 || maxReservations > PILOT_AI_MAX_SESSION_RESERVATIONS) {
        throw new Error("invalid_session_configuration");
      }
      await updateBranchPreviewValue("STUDIO_PREVIEW_AI_SESSION_ID", normalized);
      await updateBranchPreviewValue("STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS", String(maxReservations));
    },
    async setAiPause(paused) {
      await updateBranchPreviewValue("AI_DRAFTS_PAUSED", encodePilotAiControl(paused));
    },
    getDeployment,
    async redeploy(sourceDeploymentId, sessionId) {
      if (!DEPLOYMENT_RE.test(sourceDeploymentId) || !UUID_RE.test(sessionId)) {
        throw new Error("invalid_redeploy_request");
      }
      const source = await getDeployment(sourceDeploymentId);
      if (source.id !== sourceDeploymentId || !source.name || !source.commitSha || !source.gitSource
          || source.gitSource.sha !== source.commitSha) {
        throw new Error("invalid_source_deployment");
      }
      const gitSource = {
        type: source.gitSource.type,
        repoId: source.gitSource.repoId,
        ref: source.gitSource.ref,
        sha: source.commitSha,
      };
      const metadata = JSON.stringify({ pilotSessionId: sessionId });
      const result = await run([
        "api", "/v13/deployments?forceNew=1", "-X", "POST",
        "-F", `name=${source.name}`,
        "-F", `project=${options.projectId}`,
        "-F", `gitSource=${JSON.stringify(gitSource)}`,
        "-F", `meta=${metadata}`,
        "--raw", ...scope, ...globals,
      ]);
      const created = parseCreatedDeployment(parseJsonOutput(result.stdout), options.projectId);
      if (created.id === source.id) throw new Error("redeploy_not_created");
      const deployment = await getDeployment(created.id);
      if (deployment.id !== created.id || deployment.url !== created.url
          || deployment.environment !== "preview" || deployment.sessionId !== sessionId
          || deployment.commitSha !== source.commitSha || deployment.branch !== source.branch) {
        throw new Error("invalid_redeploy_response");
      }
      return deployment;
    },
    async listSessionDeployments(sessionId) {
      if (!UUID_RE.test(sessionId)) throw new Error("invalid_session_reference");
      const query = new URLSearchParams({
        projectId: options.projectId,
        "meta-pilotSessionId": sessionId,
        limit: "20",
      });
      const result = await run(["api", `/v6/deployments?${query.toString()}`, "--raw", ...scope, ...globals]);
      const payload = asObject(parseJsonOutput(result.stdout));
      if (!Array.isArray(payload.deployments) || payload.deployments.length > 20) {
        throw new Error("invalid_deployment_list");
      }
      const pagination = payload.pagination;
      if (pagination && typeof pagination === "object" && !Array.isArray(pagination)) {
        const record = pagination as Record<string, unknown>;
        if (record.next !== null && record.next !== undefined && record.next !== false) {
          throw new Error("deployment_list_truncated");
        }
      }
      return payload.deployments.map(item => {
        const deployment = parseDeployment(item, options.projectId);
        if (deployment.sessionId !== sessionId || deployment.environment !== "preview") {
          throw new Error("invalid_session_deployment");
        }
        return deployment;
      });
    },
    async waitForDeployment(id, deadline) {
      for (;;) {
        const deployment = await getDeployment(id);
        if (["READY", "ERROR", "CANCELED", "REMOVED"].includes(deployment.state)) return deployment;
        const remaining = deadline.getTime() - now().getTime();
        if (remaining <= 0) return deployment;
        await sleep(Math.min(pollMs, remaining));
      }
    },
    async getAlias(alias) {
      const result = await run(["inspect", alias, "--format=json", ...scope, ...globals]);
      const raw = asObject(parseJsonOutput(result.stdout));
      if (typeof raw.id !== "string" || !DEPLOYMENT_RE.test(raw.id)) throw new Error("invalid_alias_response");
      return { deploymentId: raw.id };
    },
    async setAlias(alias, deploymentId) {
      if (!DEPLOYMENT_RE.test(deploymentId)) throw new Error("invalid_alias_target");
      await run(["alias", "set", deploymentId, alias, ...scope, ...globals]);
    },
    async probeProtected(alias) {
      try {
        const response = await fetchBounded(fetchImpl, `https://${alias}/en/owner/sign-in`, {
          method: "HEAD",
          redirect: "manual",
        }, probeTimeoutMs);
        if (response.status < 300 || response.status >= 400) return false;
        const location = response.headers.get("location");
        if (!location) return false;
        const url = new URL(location);
        return url.protocol === "https:"
          && (url.hostname === "vercel.com" || url.hostname.endsWith(".vercel.com"))
          && (url.pathname === "/sso-api" || url.pathname.startsWith("/sso"));
      } catch {
        return false;
      }
    },
    async probeTemporaryRetired(deployment: PilotAiJournalDeployment) {
      let url: URL;
      try { url = new URL(deployment.url); } catch { return false; }
      if (!DEPLOYMENT_RE.test(deployment.id) || !DEPLOYMENT_HOST_RE.test(url.hostname)
          || url.protocol !== "https:" || Boolean(url.username) || Boolean(url.password)
          || url.pathname !== "/" || url.search || url.hash) {
        return false;
      }
      try {
        const response = await fetchBounded(fetchImpl, url.href, {
          method: "HEAD",
          redirect: "manual",
        }, probeTimeoutMs);
        return response.status === 404 || response.status === 410;
      } catch {
        return false;
      }
    },
    getBudget: options.readBudget,
    awaitOperatorTurn: options.awaitOperatorTurn ?? awaitInteractivePilotTurn,
    async removeDeployment(id) {
      if (!DEPLOYMENT_RE.test(id)) throw new Error("invalid_removal_target");
      await run(["remove", id, "--yes", ...scope, ...globals]);
    },
  };
}
