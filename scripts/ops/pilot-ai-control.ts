import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Pool } from "pg";
import { readPilotAiControlLedgerFromOperatorViews, type StoredEvent } from "../../lib/repositories/pilot-ai-ledger";
import { buildPilotAiControlSnapshot, emergencyPausePilotAi } from "../../lib/operations/pilot-ai-control-plane";
import {
  createVercelSessionControls,
  type SessionCommandRunner,
} from "../../lib/operations/pilot-ai-session-controls";
import {
  createPrivateJournalStore,
  verifyPinnedVercelProject,
} from "../../lib/operations/pilot-ai-session-store";
import type { PilotAiSessionControls, PilotAiSessionJournal } from "../../lib/operations/pilot-ai-session";
import { parsePilotAiSessionOperatorConfig } from "./pilot-ai-session";

const HELP = [
  "pilot-ai-control --status [--journal <private-journal.json> ...] [--outcomes <private-outcomes.json>]",
  "pilot-ai-control --pause",
  "--status is read-only. It reports effective Preview controls, provider configuration, the authoritative budget by owner, and supplied session journals.",
  "--pause writes only the branch Preview AI_DRAFTS_PAUSED=true control, retries bounded read-back, and prints no secrets. Follow it with pilot-ai-session --restore for each affected journal.",
  "Required environment matches ops:pilot-ai-session. Never pass credentials as arguments.",
].join("\n");
const MAX_CONTROL_FILE_BYTES = 64 * 1024;

export interface PilotAiControlCliArgs {
  help?: true;
  mode?: "status" | "pause";
  journalPaths: string[];
  outcomesPath?: string;
}

export function parsePilotAiControlCliArgs(argv: string[]): PilotAiControlCliArgs {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true, journalPaths: [] };
  let mode: "status" | "pause" | undefined;
  let outcomesPath: string | undefined;
  const journalPaths: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--status" || arg === "--pause") {
      if (mode) throw new Error("invalid_arguments");
      mode = arg === "--status" ? "status" : "pause";
      continue;
    }
    if (arg === "--journal" || arg === "--outcomes") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--") || value.length > 1024) throw new Error("invalid_arguments");
      if (arg === "--journal") journalPaths.push(value);
      else if (outcomesPath) throw new Error("invalid_arguments");
      else outcomesPath = value;
      index += 1;
      continue;
    }
    throw new Error("invalid_arguments");
  }
  if (!mode || (mode === "pause" && (journalPaths.length || outcomesPath))) throw new Error("invalid_arguments");
  return { mode, journalPaths, ...(outcomesPath ? { outcomesPath } : {}) };
}

export interface PilotAiControlCliDeps {
  env?: Record<string, string | undefined>;
  cwd?: string;
  repositoryRoot?: string;
  now?: () => Date;
  log?: (line: string) => void;
  run?: SessionCommandRunner;
  createControls?: (input: {
    config: ReturnType<typeof parsePilotAiSessionOperatorConfig>;
    now: () => Date;
    readBudget: (bucketKey: string) => Promise<{ count: number; nextSlot: number | null; blocked: boolean }>;
  }) => PilotAiSessionControls | Promise<PilotAiSessionControls>;
  readLedger?: (bucketKey: string) => Promise<{ count: number; events: readonly StoredEvent[] }>;
  readJournal?: (filePath: string) => PilotAiSessionJournal;
  readOutcomes?: (filePath: string) => Readonly<Record<string, number>>;
}

function readPrivateOutcomes(filePath: string): Readonly<Record<string, number>> {
  const resolved = path.resolve(filePath);
  const stat = statSync(resolved);
  if (!stat.isFile() || stat.size > MAX_CONTROL_FILE_BYTES) throw new Error("outcomes_invalid");
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(resolved, "utf8")); } catch { throw new Error("outcomes_invalid"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("outcomes_invalid");
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1 || !record.usableOutcomes || typeof record.usableOutcomes !== "object"
      || Array.isArray(record.usableOutcomes)) throw new Error("outcomes_invalid");
  const values = record.usableOutcomes as Record<string, unknown>;
  const clean: Record<string, number> = {};
  for (const [workspaceId, count] of Object.entries(values)) {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(workspaceId)
        || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
      throw new Error("outcomes_invalid");
    }
    clean[workspaceId.toLowerCase()] = count;
  }
  return clean;
}

export async function runPilotAiControlCli(argv: string[], deps: PilotAiControlCliDeps = {}): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  let args: PilotAiControlCliArgs;
  try { args = parsePilotAiControlCliArgs(argv); }
  catch { log(JSON.stringify({ ok: false, outcome: "blocked", reason: "invalid_arguments" })); return 2; }
  if (args.help) { log(HELP); return 0; }
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  let config: ReturnType<typeof parsePilotAiSessionOperatorConfig>;
  try { config = parsePilotAiSessionOperatorConfig(env, cwd); }
  catch { log(JSON.stringify({ ok: false, outcome: "blocked", reason: "operator_configuration_invalid" })); return 2; }
  try {
    verifyPinnedVercelProject(deps.createControls ? cwd : config.projectDirectory, config.projectId, config.teamId);
  } catch {
    if (!deps.createControls) {
      log(JSON.stringify({ ok: false, outcome: "blocked", reason: "project_link_mismatch" }));
      return 2;
    }
  }
  const now = deps.now ?? (() => new Date());
  let pool: Pool | undefined;
  try {
    let controls: PilotAiSessionControls;
    let readLedger: (bucketKey: string) => Promise<{ count: number; events: readonly StoredEvent[] }>;
    if (deps.createControls) {
      controls = await deps.createControls({ config, now, readBudget: async () => { throw new Error("not_used"); } });
      readLedger = deps.readLedger ?? (async () => { throw new Error("ledger_unavailable"); });
    } else {
      pool = new Pool({
        connectionString: config.databaseUrl, max: 1, connectionTimeoutMillis: 10_000,
        application_name: "sme-pilot-ai-control", options: "-c default_transaction_read_only=on",
      });
      const activePool = pool;
      readLedger = deps.readLedger ?? ((bucketKey) => readPilotAiControlLedgerFromOperatorViews(activePool, bucketKey));
      controls = createVercelSessionControls({
        teamId: config.teamId, projectId: config.projectId, cwd: config.projectDirectory, now,
        ...(deps.run ? { run: deps.run } : {}),
        ...(config.binary ? { binary: config.binary } : {}),
        ...(config.cliScript ? { cliScript: config.cliScript } : {}),
        ...(config.pollMs ? { pollMs: config.pollMs } : {}),
        ...(config.commandTimeoutMs ? { commandTimeoutMs: config.commandTimeoutMs } : {}),
        ...(config.probeTimeoutMs ? { probeTimeoutMs: config.probeTimeoutMs } : {}),
        readBudget: async bucketKey => {
          const raw = await readLedger(bucketKey);
          return { count: raw.count, nextSlot: null, blocked: false };
        },
      });
    }
    if (args.mode === "pause") {
      const result = await emergencyPausePilotAi(controls);
      log(JSON.stringify({ mode: "pause", ...result }));
      return result.ok ? 0 : 1;
    }
    let branch: Awaited<ReturnType<PilotAiSessionControls["getBranchControls"]>>;
    try { branch = await controls.getBranchControls(); }
    catch { log(JSON.stringify({ ok: false, outcome: "blocked", mode: "status", reason: "branch_controls_unavailable" })); return 2; }
    const effective = { ...branch, budgetId: branch.budgetId ?? config.budgetId };
    let ledger: { count: number; events: readonly StoredEvent[] } | null = null;
    let outcomes: Readonly<Record<string, number>> | undefined;
    const journals: PilotAiSessionJournal[] = [];
    let journalErrors = 0;
    try { ledger = await readLedger(`${"studio-preview-ai:"}${effective.budgetId}`); } catch { ledger = null; }
    for (const journalPath of args.journalPaths) {
      try {
        const read = deps.readJournal ?? ((filePath: string) => createPrivateJournalStore({
          filePath, repositoryRoot: deps.repositoryRoot ?? path.resolve(fileURLToPath(new URL("../..", import.meta.url))), mode: "existing",
        }).read());
        journals.push(read(journalPath));
      } catch { journalErrors += 1; }
    }
    try {
      if (args.outcomesPath) outcomes = (deps.readOutcomes ?? readPrivateOutcomes)(args.outcomesPath);
    } catch {
      log(JSON.stringify({ ok: false, outcome: "blocked", mode: "status", reason: "outcomes_invalid" }));
      return 2;
    }
    const snapshot = buildPilotAiControlSnapshot({
      now: now(), branch: effective, ledger, journals, journalErrors,
      ...(outcomes ? { usableOutcomes: outcomes } : {}),
    });
    const ok = snapshot.alerts.every(alert => alert.severity !== "critical");
    log(JSON.stringify({ ok, mode: "status", ...snapshot }));
    return ok ? 0 : 1;
  } catch {
    log(JSON.stringify({ ok: false, outcome: "blocked", mode: args.mode, reason: "unexpected_error" }));
    return 1;
  } finally {
    if (pool) await pool.end().catch(() => {});
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  process.exitCode = await runPilotAiControlCli(process.argv.slice(2));
}
