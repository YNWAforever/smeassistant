import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { recordPilotAiBaseline } from "../../lib/repositories/pilot-ai-ledger";
import { pilotAiBucketKey, pilotAiBudgetDigest } from "../../lib/studio/pilot-ai";

export interface BaselineOptions {
  budgetId: string;
  expectedCount: number;
  evidenceDigest: string;
  operatorCode: string;
}

export interface ParsedBaselineArgs {
  help?: boolean;
  options?: BaselineOptions;
}

const HELP = "pilot-ai-baseline --budget-id <id> --expected-count <0-20> --evidence-digest <64-hex> --operator-code <restricted-ref>";
const SHA256_RE = /^[0-9a-f]{64}$/i;
const BUDGET_RE = /^[a-z0-9_-]{1,80}$/i;

export function parsePilotAiBaselineArgs(argv: string[]): ParsedBaselineArgs {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag?.startsWith("--") || value === undefined || values.has(flag)) throw new Error("invalid_arguments");
    values.set(flag, value);
  }
  const allowed = new Set(["--budget-id", "--expected-count", "--evidence-digest", "--operator-code"]);
  if ([...values.keys()].some(flag => !allowed.has(flag))) throw new Error("invalid_arguments");
  const budgetId = values.get("--budget-id") ?? "";
  const expectedCount = Number(values.get("--expected-count"));
  const evidenceDigest = (values.get("--evidence-digest") ?? "").toLowerCase();
  const operatorCode = (values.get("--operator-code") ?? "").trim();
  if (!BUDGET_RE.test(budgetId) || !Number.isSafeInteger(expectedCount) || expectedCount < 0 || expectedCount > 20
      || !SHA256_RE.test(evidenceDigest) || !operatorCode || operatorCode.length > 100) {
    throw new Error("invalid_arguments");
  }
  return { options: { budgetId, expectedCount, evidenceDigest, operatorCode } };
}

export interface BaselineCliDeps {
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  record?: (input: { bucketKey: string; expectedCount: number; evidenceDigest: string; operatorCode: string }) =>
    Promise<{ ok: true } | { ok: false; reason: string }>;
}

export async function runPilotAiBaseline(argv: string[], deps: BaselineCliDeps = {}): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  let parsed: ParsedBaselineArgs;
  try {
    parsed = parsePilotAiBaselineArgs(argv);
  } catch {
    log(JSON.stringify({ recorded: false, reason: "invalid_arguments" }));
    return 2;
  }
  if (parsed.help) {
    log(HELP);
    return 0;
  }
  const options = parsed.options!;
  const env = deps.env ?? process.env;
  if (!deps.record && !env.DATABASE_URL) {
    log(JSON.stringify({ recorded: false, reason: "missing_database_url" }));
    return 2;
  }
  const bucketKey = pilotAiBucketKey(options.budgetId);
  let result: { ok: true } | { ok: false; reason: string };
  if (deps.record) {
    result = await deps.record({
      bucketKey, expectedCount: options.expectedCount, evidenceDigest: options.evidenceDigest, operatorCode: options.operatorCode,
    });
  } else {
    const pool = new Pool({ connectionString: env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10_000, application_name: "sme-pilot-ai-baseline" });
    try {
      result = await recordPilotAiBaseline(pool, {
        bucketKey, expectedCount: options.expectedCount, evidenceDigest: options.evidenceDigest, operatorCode: options.operatorCode,
      });
    } catch {
      result = { ok: false, reason: "database_error" };
    } finally {
      await pool.end().catch(() => {});
    }
  }
  log(JSON.stringify({
    bucketDigest: pilotAiBudgetDigest(bucketKey).slice(0, 16),
    startingCount: options.expectedCount,
    recorded: result.ok,
    ...(!result.ok ? { reason: result.reason } : {}),
  }));
  return result.ok ? 0 : 1;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = await runPilotAiBaseline(process.argv.slice(2));
}
