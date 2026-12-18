import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Pool } from "pg";
import { readPilotAiSessionBudgetFromOperatorViews } from "../../lib/repositories/pilot-ai-ledger";
import {
  parsePilotAiSessionApproval,
  restorePilotAiSessionFromJournal,
  runPilotAiSession,
  type PilotAiSessionApproval,
  type PilotAiSessionControls,
  type PilotAiSessionJournal,
} from "../../lib/operations/pilot-ai-session";
import {
  createVercelSessionControls,
  type VercelSessionControlsOptions,
} from "../../lib/operations/pilot-ai-session-controls";
import {
  createPrivateJournalStore,
  PILOT_AI_SESSION_MAX_FILE_BYTES,
  verifyPinnedVercelProject,
  type PrivateJournalStore,
} from "../../lib/operations/pilot-ai-session-store";

export interface PilotAiSessionCliArgs {
  help?: true;
  mode?: "plan" | "apply" | "restore";
  approvalPath?: string;
  journalPath?: string;
}

const HELP = [
  "pilot-ai-session --approval <approval.json> [--journal <private-journal.json> --apply]",
  "pilot-ai-session --restore <private-journal.json>",
  "Default is a read-only preflight. --apply requires a new private journal outside Git, configures and verifies the approved session cap before unpause and restores on every exit. --restore pauses AI, restores the verified source alias and cleans exact temporary deployments without invoking a turn.",
  "Required environment: AI_DRAFTS_PAUSED=true, PILOT_AI_SESSION_DATABASE_URL, PILOT_AI_SESSION_BUDGET_ID, PILOT_AI_SESSION_TEAM_ID, PILOT_AI_SESSION_PROJECT_ID, PILOT_AI_SESSION_ALIAS, PILOT_AI_SESSION_VERCEL_CWD. Optional: PILOT_AI_SESSION_VERCEL_CLI (absolute Vercel CLI JavaScript path).",
].join("\n");

const BUDGET_RE = /^[a-z0-9_-]{1,80}$/i;
const TEAM_RE = /^team_[a-z0-9_-]{3,200}$/i;
const PROJECT_RE = /^prj_[a-z0-9_-]{3,200}$/i;
const ALIAS_RE = /^smeassistant-[a-z0-9-]+\.vercel\.app$/;
const MAX_PATH_LENGTH = 1024;
const JOURNAL_REASONS = new Set([
  "journal_path_must_be_absolute",
  "journal_path_invalid",
  "journal_inside_repository",
  "journal_not_private_file",
  "journal_permissions_too_wide",
  "journal_too_large",
  "journal_invalid",
  "journal_already_exists",
  "journal_changed",
  "journal_write_failed",
  "journal_unavailable",
]);

export interface PilotAiSessionOperatorConfig {
  databaseUrl: string;
  budgetId: string;
  teamId: string;
  projectId: string;
  alias: string;
  projectDirectory: string;
  cliScript?: string;
  binary?: string;
  pollMs?: number;
  commandTimeoutMs?: number;
  probeTimeoutMs?: number;
}

export interface PilotAiSessionControlsFactoryInput {
  config: PilotAiSessionOperatorConfig;
  now: () => Date;
}

export interface PilotAiSessionCliDeps {
  env?: Record<string, string | undefined>;
  cwd?: string;
  log?: (line: string) => void;
  now?: () => Date;
  repositoryRoot?: string;
  fetchImpl?: VercelSessionControlsOptions["fetchImpl"];
  createControls?: (input: PilotAiSessionControlsFactoryInput) => PilotAiSessionControls | Promise<PilotAiSessionControls>;
  verifyProject?: (projectDirectory: string, projectId: string, teamId: string) => void;
}

function validPathArgument(value: string | undefined): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_PATH_LENGTH;
}

export function parsePilotAiSessionCliArgs(argv: string[]): PilotAiSessionCliArgs {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  if (argv.length === 0) throw new Error("invalid_arguments");
  const restoreIndex = argv.indexOf("--restore");
  if (restoreIndex >= 0) {
    if (argv.length !== 2 || restoreIndex !== 0 || argv[1].startsWith("--") || !validPathArgument(argv[1])) {
      throw new Error("invalid_arguments");
    }
    return { mode: "restore", journalPath: argv[1] };
  }
  let approvalPath: string | undefined;
  let journalPath: string | undefined;
  let apply = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--apply") {
      if (apply) throw new Error("invalid_arguments");
      apply = true;
      continue;
    }
    if (flag !== "--approval" && flag !== "--journal") throw new Error("invalid_arguments");
    const value = argv[index + 1];
    if (!validPathArgument(value) || value.startsWith("--")) throw new Error("invalid_arguments");
    if (flag === "--approval") {
      if (approvalPath) throw new Error("invalid_arguments");
      approvalPath = value;
    } else {
      if (journalPath) throw new Error("invalid_arguments");
      journalPath = value;
    }
    index += 1;
  }
  if (!approvalPath || (journalPath && !apply) || (apply && !journalPath)) throw new Error("invalid_arguments");
  return apply
    ? { mode: "apply", approvalPath, journalPath }
    : { mode: "plan", approvalPath };
}

function optionalPositiveInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (!/^\d+$/.test(raw)) throw new Error("operator_configuration_invalid");
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 100 || value > 120_000) throw new Error("operator_configuration_invalid");
  return value;
}

export function parsePilotAiSessionOperatorConfig(
  env: Record<string, string | undefined>,
  cwd: string,
): PilotAiSessionOperatorConfig {
  const databaseUrl = env.PILOT_AI_SESSION_DATABASE_URL?.trim() ?? "";
  const budgetId = env.PILOT_AI_SESSION_BUDGET_ID?.trim() ?? "";
  const teamId = env.PILOT_AI_SESSION_TEAM_ID?.trim() ?? "";
  const projectId = env.PILOT_AI_SESSION_PROJECT_ID?.trim() ?? "";
  const alias = env.PILOT_AI_SESSION_ALIAS?.trim() ?? "";
  const rawProjectDirectory = env.PILOT_AI_SESSION_VERCEL_CWD?.trim();
  if (!databaseUrl || !BUDGET_RE.test(budgetId) || !TEAM_RE.test(teamId)
      || !PROJECT_RE.test(projectId) || !ALIAS_RE.test(alias)) {
    throw new Error("operator_configuration_invalid");
  }
  try {
    const url = new URL(databaseUrl);
    if ((url.protocol !== "postgres:" && url.protocol !== "postgresql:") || !url.hostname) {
      throw new Error("operator_configuration_invalid");
    }
  } catch {
    throw new Error("operator_configuration_invalid");
  }
  if (rawProjectDirectory && !path.isAbsolute(rawProjectDirectory)) throw new Error("operator_configuration_invalid");
  const projectDirectory = rawProjectDirectory ? path.resolve(rawProjectDirectory) : path.resolve(cwd);
  const cliScript = env.PILOT_AI_SESSION_VERCEL_CLI?.trim() || undefined;
  const binary = env.PILOT_AI_SESSION_VERCEL_BIN?.trim() || undefined;
  if (cliScript && !path.isAbsolute(cliScript)) throw new Error("operator_configuration_invalid");
  if (binary && !path.isAbsolute(binary)) throw new Error("operator_configuration_invalid");
  const commandTimeoutMs = optionalPositiveInt(env.PILOT_AI_SESSION_COMMAND_TIMEOUT_MS);
  const probeTimeoutMs = optionalPositiveInt(env.PILOT_AI_SESSION_PROBE_TIMEOUT_MS);
  const pollMs = optionalPositiveInt(env.PILOT_AI_SESSION_POLL_MS);
  return {
    databaseUrl,
    budgetId,
    teamId,
    projectId,
    alias,
    projectDirectory,
    ...(cliScript ? { cliScript } : {}),
    ...(binary ? { binary } : {}),
    ...(pollMs ? { pollMs } : {}),
    ...(commandTimeoutMs ? { commandTimeoutMs } : {}),
    ...(probeTimeoutMs ? { probeTimeoutMs } : {}),
  };
}

function readBoundedApproval(filePath: string): unknown {
  try {
    const resolved = path.resolve(filePath);
    const stat = statSync(resolved);
    if (!stat.isFile() || stat.size > PILOT_AI_SESSION_MAX_FILE_BYTES) throw new Error("invalid_approval");
    return JSON.parse(readFileSync(resolved, "utf8"));
  } catch {
    throw new Error("invalid_approval");
  }
}

function readValidatedApproval(filePath: string, config: PilotAiSessionOperatorConfig): PilotAiSessionApproval {
  const parsed = parsePilotAiSessionApproval(readBoundedApproval(filePath));
  if (!parsed.ok) throw new Error("invalid_approval");
  const approval = parsed.value;
  if (approval.alias !== config.alias || approval.projectId !== config.projectId
      || approval.teamId !== config.teamId || approval.budgetId !== config.budgetId) {
    throw new Error("approval_scope_mismatch");
  }
  return approval;
}

function controlWithJournal(
  controls: PilotAiSessionControls,
  store: PrivateJournalStore | undefined,
): PilotAiSessionControls {
  if (!store) return controls;
  return new Proxy(controls, {
    get(target, property) {
      if (property === "writeJournal") return (journal: PilotAiSessionJournal) => store.write(journal);
      return Reflect.get(target, property, target);
    },
  });
}

function logJournalFailure(
  log: (line: string) => void,
  mode: string,
  error: unknown,
): number {
  const candidate = error instanceof Error ? error.message : "";
  const reason = JOURNAL_REASONS.has(candidate) ? candidate : "journal_unavailable";
  log(JSON.stringify({ ok: false, mode, outcome: "blocked", reason }));
  return reason === "journal_path_must_be_absolute" || reason === "journal_inside_repository"
    || reason === "journal_not_private_file" || reason === "journal_invalid" || reason === "journal_already_exists"
    ? 2 : 1;
}

function resultExitCode(ok: boolean): number {
  return ok ? 0 : 1;
}

export async function runPilotAiSessionCli(
  argv: string[],
  deps: PilotAiSessionCliDeps = {},
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  let args: PilotAiSessionCliArgs;
  try { args = parsePilotAiSessionCliArgs(argv); }
  catch {
    log(JSON.stringify({ ok: false, outcome: "blocked", reason: "invalid_arguments" }));
    return 2;
  }
  if (args.help) {
    log(HELP);
    return 0;
  }
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  if (env.AI_DRAFTS_PAUSED !== "true") {
    log(JSON.stringify({ ok: false, mode: args.mode, outcome: "blocked", reason: "paused_state_not_confirmed" }));
    return 2;
  }
  let config: PilotAiSessionOperatorConfig;
  try { config = parsePilotAiSessionOperatorConfig(env, cwd); }
  catch {
    log(JSON.stringify({ ok: false, mode: args.mode, outcome: "blocked", reason: "operator_configuration_invalid" }));
    return 2;
  }

  let approval: PilotAiSessionApproval | undefined;
  if (args.mode !== "restore") {
    try { approval = readValidatedApproval(args.approvalPath!, config); }
    catch (error) {
      log(JSON.stringify({
        ok: false, mode: args.mode, outcome: "blocked",
        reason: error instanceof Error && error.message === "approval_scope_mismatch" ? "approval_scope_mismatch" : "invalid_approval",
      }));
      return 2;
    }
  }

  let journalStore: PrivateJournalStore | undefined;
  if (args.mode === "apply") {
    try {
      journalStore = createPrivateJournalStore({
        filePath: args.journalPath!,
        repositoryRoot: deps.repositoryRoot ?? path.resolve(fileURLToPath(new URL("../..", import.meta.url))),
        mode: "create",
      });
    } catch (error) {
      return logJournalFailure(log, args.mode!, error);
    }
  } else if (args.mode === "restore") {
    try {
      journalStore = createPrivateJournalStore({
        filePath: args.journalPath!,
        repositoryRoot: deps.repositoryRoot ?? path.resolve(fileURLToPath(new URL("../..", import.meta.url))),
        mode: "existing",
      });
    } catch (error) {
      return logJournalFailure(log, args.mode!, error);
    }
  }

  try {
    (deps.verifyProject ?? verifyPinnedVercelProject)(
      config.projectDirectory, config.projectId, config.teamId,
    );
  } catch {
    log(JSON.stringify({ ok: false, mode: args.mode, outcome: "blocked", reason: "project_link_mismatch" }));
    return 2;
  }

  const now = deps.now ?? (() => new Date());
  let pool: Pool | undefined;
  let controls: PilotAiSessionControls;
  try {
    if (deps.createControls) {
      controls = await deps.createControls({ config, now });
    } else {
      pool = new Pool({
        connectionString: config.databaseUrl,
        max: 1,
        connectionTimeoutMillis: 10_000,
        application_name: "sme-pilot-ai-session",
      });
      const activePool = pool;
      controls = createVercelSessionControls({
        teamId: config.teamId,
        projectId: config.projectId,
        cwd: config.projectDirectory,
        now,
        ...(config.cliScript ? { cliScript: config.cliScript } : {}),
        ...(config.binary ? { binary: config.binary } : {}),
        ...(config.pollMs ? { pollMs: config.pollMs } : {}),
        ...(config.commandTimeoutMs ? { commandTimeoutMs: config.commandTimeoutMs } : {}),
        ...(config.probeTimeoutMs ? { probeTimeoutMs: config.probeTimeoutMs } : {}),
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        readBudget: async (bucketKey, workspaceId) =>
          readPilotAiSessionBudgetFromOperatorViews(activePool, bucketKey, workspaceId),
      });
    }

    if (args.mode === "restore") {
      let initial: PilotAiSessionJournal;
      try { initial = journalStore!.read(); }
      catch (error) { return logJournalFailure(log, "restore", error); }
      const restored = await restorePilotAiSessionFromJournal(initial, controls, {
        alias: config.alias,
        projectId: config.projectId,
        teamId: config.teamId,
        budgetId: config.budgetId,
      });
      if (restored.outcome === "invalid_journal" || (restored.outcome === "blocked" && restored.reason === "journal_scope_mismatch")) {
        log(JSON.stringify({ ...restored, mode: "restore" }));
        return 2;
      }
      let journalUpdated = false;
      try {
        await journalStore!.write(restored.journal);
        journalUpdated = true;
      } catch (error) {
        const candidate = error instanceof Error ? error.message : "";
        const reason = JOURNAL_REASONS.has(candidate) ? candidate : "journal_write_failed";
        log(JSON.stringify({
          ok: false, mode: "restore", outcome: restored.outcome,
          reason: restored.ok ? reason : restored.reason,
          restore: restored.restore,
          journalUpdated,
        }));
        return 1;
      }
      log(JSON.stringify({
        ok: restored.ok,
        mode: "restore",
        outcome: restored.outcome,
        ...(restored.ok ? {} : { reason: restored.reason }),
        restore: restored.restore,
        journalUpdated,
      }));
      return resultExitCode(restored.ok);
    }

    const runControls = controlWithJournal(controls, journalStore);
    const result = await runPilotAiSession(approval, runControls, { apply: args.mode === "apply" });
    log(JSON.stringify({ mode: args.mode, ...result }));
    return resultExitCode(result.ok);
  } catch (error) {
    const candidate = error instanceof Error ? error.message : "";
    if (["vercel_cli_unavailable", "shell_free_vercel_cli_required", "invalid_session_configuration"].includes(candidate)) {
      log(JSON.stringify({ ok: false, mode: args.mode, outcome: "blocked", reason: "operator_configuration_invalid" }));
      return 2;
    }
    if (JOURNAL_REASONS.has(candidate)) return logJournalFailure(log, args.mode!, error);
    log(JSON.stringify({ ok: false, mode: args.mode, outcome: "blocked", reason: "unexpected_error" }));
    return 1;
  } finally {
    if (pool) await pool.end().catch(() => {});
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = await runPilotAiSessionCli(process.argv.slice(2));
}
