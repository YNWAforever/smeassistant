import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { recoverPilotAiUsage } from "../../lib/operations/pilot-ai-recovery";

export interface PilotReconcileArgs {
  help?: true;
  statement?: string;
  signature?: string;
  apply?: boolean;
}

const HELP = "pilot-ai-reconcile --statement <signed-statement.json> --signature <signature.bin> [--apply]\nDefault is a read-only dry run. Environment: AI_DRAFTS_PAUSED=true, PILOT_AI_RECONCILE_DATABASE_URL, STUDIO_PREVIEW_AI_BUDGET_ID, PILOT_AI_RECONCILE_OPERATOR_ID, PILOT_AI_RECONCILE_PUBLIC_KEY_FILE, OPERATOR_EMAILS.";

export function parsePilotAiReconcileArgs(argv: string[]): PilotReconcileArgs {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  const values = new Map<string, string>();
  let apply = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--apply") {
      if (apply) throw new Error("invalid_arguments");
      apply = true;
      continue;
    }
    if (flag !== "--statement" && flag !== "--signature") throw new Error("invalid_arguments");
    const value = argv[index + 1];
    if (!value || value.startsWith("--") || values.has(flag)) throw new Error("invalid_arguments");
    values.set(flag, value);
    index += 1;
  }
  const statement = values.get("--statement");
  const signature = values.get("--signature");
  if (!statement || !signature || statement.length > 1024 || signature.length > 1024) throw new Error("invalid_arguments");
  return { statement, signature, apply };
}

async function main(argv: string[]): Promise<number> {
  let parsed: PilotReconcileArgs;
  try { parsed = parsePilotAiReconcileArgs(argv); }
  catch { console.error(JSON.stringify({ reconciled: false, reason: "invalid_arguments" })); return 2; }
  if (parsed.help) { console.log(HELP); return 0; }
  const {
    AI_DRAFTS_PAUSED, PILOT_AI_RECONCILE_DATABASE_URL: connectionString,
    STUDIO_PREVIEW_AI_BUDGET_ID: budgetId, PILOT_AI_RECONCILE_OPERATOR_ID: operatorId,
    PILOT_AI_RECONCILE_PUBLIC_KEY_FILE: keyFile, OPERATOR_EMAILS: allowlist,
  } = process.env;
  if (AI_DRAFTS_PAUSED !== "true") {
    console.error(JSON.stringify({ reconciled: false, reason: "paused_state_not_confirmed" }));
    return 2;
  }
  if (!connectionString || !budgetId || !/^[a-z0-9_-]{1,80}$/i.test(budgetId) || !operatorId || !keyFile || !allowlist) {
    console.error(JSON.stringify({ reconciled: false, reason: "operator_configuration_invalid" }));
    return 2;
  }
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000, application_name: "sme-pilot-ai-reconcile" });
  try {
    const result = await recoverPilotAiUsage(pool, {
      payload: readFileSync(parsed.statement!, "utf8"),
      signature: readFileSync(parsed.signature!).toString("base64"),
    }, {
      operatorId,
      publicKey: readFileSync(keyFile, "utf8"),
      allowlist,
      bucketKey: `studio-preview-ai:${budgetId}`,
    }, parsed.apply === true);
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  } catch {
    // External evidence and database diagnostics stay in their restricted stores.
    console.error("Pilot reconciliation could not be verified. Check the approved evidence and current paused ledger state.");
    return 1;
  } finally {
    await pool.end().catch(() => {});
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = await main(process.argv.slice(2));
}
