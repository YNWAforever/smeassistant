import { createHash, createPublicKey, verify } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { isAllowedOperatorEmail } from "../auth/operator-allowlist";
import { providerUsageFromInput, completeVerifiedAttempt, type ProviderUsageRecord } from "../workspace/provider-usage";

const uuid = z.string().uuid();
const tokens = z.number().int().min(0).max(2147483647);
const schema = z.object({
  version: z.literal(1), workspaceId: uuid, runId: uuid, attemptId: uuid, operatorId: uuid,
  model: z.string().min(1).max(150), startedAt: z.string().datetime(), issuedAt: z.string().datetime(),
  evidenceSha256: z.string().regex(/^[0-9a-f]{64}$/),
  match: z.object({ source: z.enum(["request", "opencode_session"]), id: z.string().regex(/^[\w.:-]{1,200}$/) }).strict(),
  disposition: z.enum(["reported", "rejected_unbilled"]), inputTokens: tokens, outputTokens: tokens,
}).strict();

type Evidence = z.infer<typeof schema>;
type Authority = { operatorId: string; publicKey: string };
type Signed = { payload: string; signature: string };

function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw new Error("unverified_campaign_usage");
}

// The operator signs the exact bytes of the statement after matching external evidence.
// No owner-facing endpoint, bearer key or provider error is a settlement authority.
export function verifyEvidence(signed: Signed, authority: Authority, now: Date): Evidence {
  requireMatch(signed.payload.length <= 4096 && /^[A-Za-z0-9+/]{86}==$/.test(signed.signature));
  requireMatch(authority.publicKey.startsWith("-----BEGIN PUBLIC KEY-----"));
  const key = createPublicKey(authority.publicKey);
  requireMatch(key.asymmetricKeyType === "ed25519" &&
    verify(null, Buffer.from(signed.payload), key, Buffer.from(signed.signature, "base64")));
  const record = schema.parse(JSON.parse(signed.payload));
  const age = now.getTime() - Date.parse(record.issuedAt);
  requireMatch(age >= 0 && age <= 86400000 && Date.parse(record.issuedAt) >= Date.parse(record.startedAt));
  requireMatch(record.operatorId === authority.operatorId);
  requireMatch((record.disposition === "rejected_unbilled") === (record.inputTokens === 0 && record.outputTokens === 0));
  return record;
}

export function reconcileAttempt(usage: ProviderUsageRecord, record: Evidence, now: Date) {
  const attempt = usage.attempts[record.attemptId];
  requireMatch(attempt && attempt.id === record.attemptId && attempt.model === record.model &&
    attempt.startedAt === record.startedAt);
  if (record.match.source === "request") {
    requireMatch(attempt.providerRequestId === record.match.id &&
      Object.values(usage.attempts).filter(a => a.providerRequestId === record.match.id).length === 1);
  } else {
    // OpenCode uses the run ID as its session. Multiple attempts share that ID.
    requireMatch(!attempt.providerRequestId && attempt.provider === "opencode" && attempt.sessionId === record.runId &&
      record.match.id === record.runId &&
      record.model === "deepseek-v4.1-flash" && Object.keys(usage.attempts).length === 1);
  }
  const updated = completeVerifiedAttempt(usage, attempt.id,
    record.disposition === "reported" ? "reported" : "rejected",
    record.inputTokens, record.outputTokens, now.toISOString());
  requireMatch(Number.isFinite(updated.attempts[attempt.id].costUsd));
  return updated;
}

export async function recoverCampaignUsage(pool: Pick<Pool, "connect">, signed: Signed,
  authority: Authority & { allowlist: string }, apply = false) {
  const record = verifyEvidence(signed, authority, new Date());
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
    await client.query("SET LOCAL lock_timeout = '5s'");
    const operator = await client.query(
      `SELECT id, email FROM app_users
       WHERE lower(btrim(email)) = (SELECT lower(btrim(email)) FROM app_users WHERE id = $1)
       LIMIT 2`, [record.operatorId]);
    requireMatch(operator.rows.length === 1 && operator.rows[0].id === record.operatorId &&
      isAllowedOperatorEmail(operator.rows[0].email, authority.allowlist));
    const result = await client.query(
      `SELECT r.input->'provider_usage' AS provider_usage, a.location_id, r.state, r.finished_at
       FROM action_runs r JOIN actions a ON a.workspace_id=r.workspace_id AND a.id=r.action_id
       WHERE r.workspace_id=$1 AND r.id=$2 AND r.agent_key='promotion_copy' AND r.input ? 'campaign'
         AND a.template_key IN ('offer-google-post','offer-instagram-post')
         AND r.state IN ('failed','timed_out','cancelled','succeeded')
       ${apply ? "FOR UPDATE OF a,r" : ""}`, [record.workspaceId, record.runId]);
    const row = result.rows[0];
    requireMatch(row && row.finished_at && new Date(row.finished_at).getTime() <= Date.parse(record.issuedAt));
    const previous = providerUsageFromInput(row);
    requireMatch(previous && previous.status !== "complete");
    const updated = reconcileAttempt(previous, record, new Date());
    const idempotencyKey = "campaign-recovery:" + record.evidenceSha256;
    const seen = await client.query("SELECT 1 FROM audit_events WHERE idempotency_key=$1", [idempotencyKey]);
    requireMatch(seen.rows.length === 0);
    if (apply) {
      const write = await client.query(
        `UPDATE action_runs SET input=jsonb_set(input,'{provider_usage}',$3::jsonb,false),
         input_tokens=$4,output_tokens=$5,cost_usd=$6 WHERE workspace_id=$1 AND id=$2`,
        [record.workspaceId, record.runId, JSON.stringify(updated), updated.inputTokens, updated.outputTokens, updated.costUsd]);
      requireMatch(write.rowCount === 1);
      const audit = await client.query(
        `INSERT INTO audit_events(workspace_id,location_id,actor_type,actor_id,event,entity_type,entity_id,payload,idempotency_key)
         VALUES ($1,$2,'user',$3,'run.usage_reconciled','action_run',$4,$5,$6)`,
        [record.workspaceId, row.location_id, record.operatorId, record.runId, JSON.stringify({
          attempt_id: record.attemptId, disposition: record.disposition, source: record.match.source,
          statement_sha256: createHash("sha256").update(signed.payload).digest("hex"),
          before: previous.status, after: updated.status, input_tokens: record.inputTokens, output_tokens: record.outputTokens,
        }), idempotencyKey]);
      requireMatch(audit.rowCount === 1);
    }
    const end = await client.query(apply ? "COMMIT" : "ROLLBACK");
    requireMatch(!apply || end.command === "COMMIT");
    return { applied: apply, before: previous.status, after: updated.status, estimatedRunCostUsd: updated.costUsd };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}
