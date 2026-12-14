import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recoverCampaignUsage } from "../../lib/operations/campaign-recovery";
import { beginProviderUsage, settleProviderUsage } from "../../lib/workspace/provider-usage";
import { applySchema } from "./schema";
import { actionRunRepository, ActionRunUsageUncertainError } from "../../lib/repositories/artifacts";
import { withTransaction } from "../../lib/db/transaction";
import { workspaceReadRepository } from "../../lib/repositories/workspace-read";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

describe.runIf(process.env.NEON_INTEGRATION === "1")("Campaign operator settlement", () => {
  let fixture: NeonDatabaseFixture, db: Pool, operatorId: string;
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
  const allowlist = "recovery@example.test";
  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    await applySchema(fixture.databaseUrl);
    db = new Pool({ connectionString: fixture.databaseUrl, options: "-c role=sme_app_runtime" });
    operatorId = (await db.query("INSERT INTO app_users(email) VALUES($1) RETURNING id", [allowlist])).rows[0].id;
  });
  afterAll(async () => { await db?.end(); fixture?.stop(); });

  async function setup(disposition: "unknown" | "rejected" | "reported" = "unknown") {
    const workspaceId = (await db.query("INSERT INTO workspaces(slug,market,timezone) VALUES($1,'hk','Asia/Hong_Kong') RETURNING id", [randomUUID()])).rows[0].id;
    const actionId = (await db.query(`INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key)
      VALUES ($1,'offer-instagram-post','{}','{}','{}','low',0,'[]',5,'Beta',$2) RETURNING id`, [workspaceId, randomUUID()])).rows[0].id;
    const runId = randomUUID(), attemptId = randomUUID(), model = "deepseek-v4.1-flash";
    const startedAt = new Date(Date.now() - 60000).toISOString();
    const usage = settleProviderUsage(beginProviderUsage(null, { id: attemptId, model, startedAt, provider: "opencode", sessionId: runId }), attemptId,
      { state: disposition, usage: { inputTokens: disposition === "reported" ? 23 : null, outputTokens: null }, reason: "provider_unavailable" }, startedAt);
    await db.query(`INSERT INTO action_runs(id,workspace_id,action_id,agent_key,state,input,started_at,finished_at)
      VALUES($1,$2,$3,'promotion_copy','failed',$4,$5,$5)`,
      [runId, workspaceId, actionId, JSON.stringify({ campaign: { requestId: randomUUID(), brief: { goal: "private text" } }, provider_usage: usage }), startedAt]);
    function signed(patch = {}) {
      const payload = JSON.stringify({ version: 1, workspaceId, runId, attemptId, operatorId, model, startedAt,
        issuedAt: new Date().toISOString(), evidenceSha256: runId.replaceAll("-", "").repeat(2),
        match: { source: "opencode_session", id: runId }, disposition: "reported", inputTokens: 23, outputTokens: 12, ...patch });
      return { payload, signature: sign(null, Buffer.from(payload), keys.privateKey).toString("base64") };
    }
    const read = async () => (await db.query(`SELECT state, input_tokens, output_tokens, cost_usd::float AS cost,
      input#>>'{provider_usage,status}' AS status, input#>>'{campaign,brief,goal}' AS goal,
      (SELECT count(*)::int FROM output_versions WHERE action_id=$2) AS versions,
      (SELECT count(*)::int FROM action_runs WHERE action_id=$2) AS runs,
      (SELECT count(*)::int FROM deliveries WHERE workspace_id=$3) AS deliveries,
      (SELECT count(*)::int FROM action_runs WHERE action_id=$2 AND input#>>'{provider_usage,status}' IN ('unknown','partial','pending')) AS blocked,
      (SELECT jsonb_agg(payload) FROM audit_events WHERE entity_id=$1 AND event='run.usage_reconciled') AS audits
      FROM action_runs WHERE id=$1`, [runId, actionId, workspaceId])).rows[0];
    const queue = () => actionRunRepository(work => withTransaction(work, db)).queue({
      actionId, actorId: operatorId, agentKey: "promotion_copy", promptVersion: "test", input: {}, model, now: new Date(),
    });
    return { read, signed, authority: { operatorId, publicKey, allowlist }, runId, attemptId, queue, workspaceId };
  }

  it("refuses unauthorized, mismatched or superseded evidence and dry-runs without writes", async () => {
    const { read, signed, authority, runId } = await setup();
    const baseline = await read();
    expect(baseline).toMatchObject({ status: "unknown", cost: null, blocked: 1 });
    await expect(recoverCampaignUsage(db, signed(), { ...authority, allowlist: "" }, true)).rejects.toThrow();
    await expect(recoverCampaignUsage(db, signed({ workspaceId: randomUUID() }), authority, true)).rejects.toThrow();
    expect(await recoverCampaignUsage(db, signed(), authority)).toMatchObject({ applied: false, after: "complete" });
    expect(await read()).toEqual(baseline);
    await db.query("UPDATE action_runs SET state='running' WHERE id=$1", [runId]);
    await expect(recoverCampaignUsage(db, signed(), authority, true)).rejects.toThrow();
  });

  it.each(["reported", "rejected"] as const)("gates a new request on verified %s usage", async disposition => {
    const { queue, authority, signed, read } = await setup(disposition);
    await expect(queue()).rejects.toBeInstanceOf(ActionRunUsageUncertainError);
    const patch = disposition === "reported" ? {} : { disposition: "rejected_unbilled", inputTokens: 0, outputTokens: 0 };
    await recoverCampaignUsage(db, signed(patch), authority, true);
    expect(await read()).toMatchObject({ blocked: 0, runs: 1, versions: 0 });
    await expect(queue()).resolves.toMatch(/^[a-f0-9-]{36}$/);
  });

  it("requires an unambiguous operator identity even with a valid signed statement", async () => {
    const { read, signed, authority } = await setup();
    const other = await db.query("INSERT INTO app_users(email) VALUES($1) RETURNING id", [allowlist.toUpperCase()]);
    try {
      await expect(recoverCampaignUsage(db, signed(), authority, true)).rejects.toThrow();
      expect(await read()).toMatchObject({ status: "unknown", cost: null, audits: null });
    } finally {
      await db.query("DELETE FROM app_users WHERE id=$1", [other.rows[0].id]);
    }
  });

  it("serializes concurrent settlement, removes only the block, and never reruns the model", async () => {
    const { read, signed, authority, attemptId, workspaceId } = await setup();
    const evidence = signed();
    const results = await Promise.allSettled([1, 2].map(() => recoverCampaignUsage(db, evidence, authority, true)));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const final = await read();
    expect(final).toMatchObject({ status: "complete", state: "failed", blocked: 0, goal: "private text", input_tokens: 23,
      output_tokens: 12, deliveries: 0, versions: 0, runs: 1, audits: [{ attempt_id: attemptId, disposition: "reported" }] });
    expect(final.cost).toBeGreaterThan(0);
    expect(JSON.stringify(final.audits)).not.toContain("private text");
    const activity = await workspaceReadRepository(db).activity(workspaceId, 20);
    expect(activity.map(event => event.event)).not.toContain("run.usage_reconciled");
    expect(JSON.stringify(activity)).not.toContain(attemptId);
    await expect(recoverCampaignUsage(db, signed({ outputTokens: 20 }), authority, true)).rejects.toThrow();
    expect(await read()).toEqual(final);
  });

  it("rolls back accounting on audit failure and permits a verified unbilled rejection", async () => {
    const { read, signed, authority } = await setup();
    const before = await read();
    const admin = new Pool({ connectionString: fixture.databaseUrl });
    try {
      await admin.query("ALTER TABLE audit_events ADD CONSTRAINT test_atomic_recovery CHECK (event <> 'run.usage_reconciled') NOT VALID");
      await expect(recoverCampaignUsage(db, signed(), authority, true)).rejects.toThrow();
      expect(await read()).toEqual(before);
    } finally {
      await admin.query("ALTER TABLE audit_events DROP CONSTRAINT IF EXISTS test_atomic_recovery");
      await admin.end();
    }
    await recoverCampaignUsage(db, signed({ disposition: "rejected_unbilled", inputTokens: 0, outputTokens: 0 }), authority, true);
    expect(await read()).toMatchObject({ cost: 0, input_tokens: 0, output_tokens: 0, blocked: 0, runs: 1, versions: 0 });
  });
});
