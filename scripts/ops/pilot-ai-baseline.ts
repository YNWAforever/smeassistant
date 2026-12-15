import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";

export interface BaselineOptions {
  budgetId: string;
  expectedCount: number;
  evidenceDigest: string;
  operatorCode: string;
}
export interface ParsedBaselineArgs { help?: boolean; options?: BaselineOptions; }

const HELP = "pilot-ai-baseline --budget-id <id> --expected-count <0-20> --evidence-digest <64-hex> --operator-code <restricted-ref>";
const SHA256_RE = /^[0-9a-f]{64}$/i;
const BUDGET_RE = /^[a-z0-9_-]{1,80}$/i;
const BUCKET_PREFIX = "studio-preview-ai:";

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
      || !SHA256_RE.test(evidenceDigest) || !operatorCode || operatorCode.length > 100) throw new Error("invalid_arguments");
  return { options: { budgetId, expectedCount, evidenceDigest, operatorCode } };
}

export interface BaselineCliDeps {
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  record?: (input: { bucketKey: string; expectedCount: number; evidenceDigest: string; operatorCode: string }) =>
    Promise<{ ok: true } | { ok: false; reason: string }>;
}

function digestFor(bucketKey: string): string {
  return createHash("sha256").update(bucketKey).digest("hex");
}

async function recordWithPool(pool: Pool, input: { bucketKey: string; expectedCount: number; evidenceDigest: string; operatorCode: string }) {
  const digest = digestFor(input.bucketKey);
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '1500ms'");
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    const bucket = await client.query<{ request_count: number }>("SELECT request_count FROM rate_limit_buckets WHERE bucket_key = $1 FOR UPDATE", [input.bucketKey]);
    if (bucket.rows.length !== 1) { await client.query("ROLLBACK"); return { ok: false as const, reason: "missing_bucket" }; }
    if (Number(bucket.rows[0].request_count) !== input.expectedCount) { await client.query("ROLLBACK"); return { ok: false as const, reason: "count_mismatch" }; }
    const existing = await client.query<{ event: string }>("SELECT event FROM audit_events WHERE idempotency_key LIKE $1 ORDER BY id LIMIT 1", [`pilot-ai:v1:${digest}:%`]);
    if (existing.rows.some(row => row.event === "pilot.ai_baseline")) { await client.query("ROLLBACK"); return { ok: false as const, reason: "already_recorded" }; }
    if (existing.rows.length > 0) { await client.query("ROLLBACK"); return { ok: false as const, reason: "existing_attempts" }; }
    await client.query(
      `INSERT INTO audit_events(idempotency_key, workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
       VALUES($1,NULL,'system',NULL,'pilot.ai_baseline','pilot_ai_budget',NULL,$2::jsonb)`,
      [`pilot-ai:v1:${digest}:baseline`, JSON.stringify({
        version: 1, budget_digest: digest, starting_count: input.expectedCount,
        evidence_digest: input.evidenceDigest.toLowerCase(), operator_code: input.operatorCode.trim(),
      })],
    );
    const end = await client.query("COMMIT");
    if (end.command === "ROLLBACK") throw new Error("rollback");
    return { ok: true as const };
  } catch {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    return { ok: false as const, reason: "database_error" };
  } finally {
    client.release(discard);
  }
}

export async function runPilotAiBaseline(argv: string[], deps: BaselineCliDeps = {}): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  let parsed: ParsedBaselineArgs;
  try { parsed = parsePilotAiBaselineArgs(argv); }
  catch { log(JSON.stringify({ recorded: false, reason: "invalid_arguments" })); return 2; }
  if (parsed.help) { log(HELP); return 0; }
  const options = parsed.options!;
  const env = deps.env ?? process.env;
  if (env.AI_DRAFTS_PAUSED !== "true") {
    log(JSON.stringify({ recorded: false, reason: "paused_state_not_confirmed" }));
    return 2;
  }
  if (!deps.record && !env.DATABASE_URL) {
    log(JSON.stringify({ recorded: false, reason: "missing_database_url" }));
    return 2;
  }
  const bucketKey = `${BUCKET_PREFIX}${options.budgetId}`;
  let result: { ok: true } | { ok: false; reason: string };
  if (deps.record) {
    result = await deps.record({
      bucketKey, expectedCount: options.expectedCount, evidenceDigest: options.evidenceDigest, operatorCode: options.operatorCode,
    });
  } else {
    const pool = new Pool({ connectionString: env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10_000, application_name: "sme-pilot-ai-baseline" });
    try {
      result = await recordWithPool(pool, {
        bucketKey, expectedCount: options.expectedCount, evidenceDigest: options.evidenceDigest, operatorCode: options.operatorCode,
      });
    } finally { await pool.end().catch(() => {}); }
  }
  log(JSON.stringify({
    bucketDigest: digestFor(bucketKey).slice(0, 16),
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
