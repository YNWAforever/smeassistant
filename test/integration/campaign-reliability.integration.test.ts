import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readCampaignReliability } from "../../lib/repositories/campaign-reliability";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

describe.runIf(process.env.NEON_INTEGRATION === "1")("Campaign reliability aggregates", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await applyMigrations(owner);
    const login = new URL(fixture.databaseUrl);
    login.username = "campaign_reliability_runtime";
    const fixturePass = randomUUID();
    login.password = fixturePass;
    await owner.query(`CREATE ROLE campaign_reliability_runtime LOGIN PASSWORD '${fixturePass}' IN ROLE sme_app_runtime`);
    runtime = new Pool({ connectionString: login.href });
  });

  afterAll(async () => {
    await Promise.allSettled([owner?.end(), runtime?.end()]);
    fixture?.stop();
  });

  async function seedWorkspace() {
    const workspace = await runtime.query<{ id: string }>(
      "INSERT INTO workspaces(slug,market,timezone) VALUES($1,'hk','Asia/Hong_Kong') RETURNING id",
      [randomUUID()],
    );
    const workspaceId = workspace.rows[0].id;
    const action = await runtime.query<{ id: string }>(
      `INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,
                           priority_factors,effort_minutes,capability,dedupe_key)
       VALUES($1,'offer-instagram-post','{}','{}','{}','low',0,'[]',5,'Beta',$2) RETURNING id`,
      [workspaceId, randomUUID()],
    );
    return { workspaceId, actionId: action.rows[0].id };
  }

  it("returns only campaign aggregates, ignoring unrelated and malformed correction records", async () => {
    const empty = {
      runs: 0, providerAttempts: 0, unconfirmedReservations: 0, correctionAttempts: 0, correctedRuns: 0,
      failedRuns: 0, outstandingUsageRuns: 0, p95LatencyMs: null,
      completeCostUsd: null, partialCostUsd: null, runsWithoutCompleteCost: 0,
    };
    expect(await readCampaignReliability(runtime)).toEqual(empty);

    const first = await seedWorkspace();
    const second = await seedWorkspace();
    const privateText = "Unpublished campaign for owner@example.test";
    const campaign = { brief: { goal: privateText } };

    async function run(
      scope: typeof first, state: string, durationMs: number | null, cost: number | null,
      input: Record<string, unknown>,
    ) {
      const { rows } = await runtime.query<{ id: string }>(
        `INSERT INTO action_runs(workspace_id,action_id,agent_key,state,input,output,error,cost_usd,started_at,finished_at)
         VALUES($1,$2,'promotion_copy',$3,$4,$5,$6,$7,now(),
                now() + $8::double precision * interval '1 millisecond') RETURNING id`,
        [scope.workspaceId, scope.actionId, state, JSON.stringify(input), JSON.stringify({ body: privateText }), privateText, cost, durationMs],
      );
      return rows[0].id;
    }

    async function audit(
      workspaceId: string, runId: string, event: string, correction: unknown, entityType = "action_run",
    ) {
      await runtime.query(
        `INSERT INTO audit_events(workspace_id,actor_type,event,entity_type,entity_id,payload)
         VALUES($1,'system',$2,$3,$4,$5)`,
        [workspaceId, event, entityType, runId, JSON.stringify({ length_correction: correction, reason: privateText })],
      );
    }

    const corrected = { limit: 100, original: 150, final: 90, corrected: true };
    const timedOut = await run(first, "timed_out", null, null, {
      campaign,
      provider_usage: { status: "unknown", attempts: {
        expired: { state: "rejected", reason: "deadline_before_dispatch", costUsd: 0 },
        dispatched: { state: "unknown", reason: "network_error", costUsd: null },
      } },
    });
    expect(await readCampaignReliability(runtime)).toMatchObject({
      providerAttempts: 1, unconfirmedReservations: 0, partialCostUsd: null,
    });

    const success = await run(first, "succeeded", 1000, 0.003, {
      campaign,
      provider_usage: { status: "complete", attempts: {
        first: { state: "reported", costUsd: 0.002 },
        second: { state: "reported", costUsd: 0.001 },
      } },
    });
    const failure = await run(second, "failed", 2000, null, {
      campaign,
      provider_usage: { status: "partial", attempts: {
        first: { state: "reported", costUsd: 0.001 },
        limitedByProvider: { state: "rejected", reason: "provider_rate_limited", costUsd: null },
        paused: { state: "rejected", reason: "ai_paused", costUsd: 0 },
        unconfigured: { state: "rejected", reason: "provider_unconfigured", costUsd: 0 },
      } },
    });
    const running = await run(second, "running", null, null, {
      campaign, provider_usage: { status: "pending", attempts: { first: { state: "pending", costUsd: null } } },
    });
    const legacy = await run(second, "succeeded", null, 0, { campaign });
    const ordinary = await run(first, "failed", 5000, 8, { provider_usage: { status: "partial", attempts: { first: { costUsd: 8 } } } });

    await audit(first.workspaceId, success, "run.succeeded", corrected);
    await audit(first.workspaceId, success, "run.succeeded", corrected); // A duplicate can't inflate the aggregate.
    await audit(second.workspaceId, failure, "run.failed", { ...corrected, final: null, corrected: false });
    await audit(first.workspaceId, timedOut, "run.timed_out", corrected);
    await audit(first.workspaceId, running, "run.failed", corrected); // Wrong workspace.
    await audit(second.workspaceId, running, "run.failed", corrected, "action"); // Wrong entity type.
    await audit(second.workspaceId, legacy, "run.succeeded", { ...corrected, corrected: "true" });
    await audit(second.workspaceId, legacy, "run.succeeded", { ...corrected, original: "150" });
    await audit(second.workspaceId, legacy, "run.succeeded", { limit: 100, original: 150, corrected: false });
    await audit(second.workspaceId, legacy, "run.succeeded", true);
    await audit(first.workspaceId, ordinary, "run.failed", corrected);

    expect(await readCampaignReliability(runtime)).toEqual({
      runs: 5, providerAttempts: 5, unconfirmedReservations: 1, correctionAttempts: 2, correctedRuns: 1,
      failedRuns: 2, outstandingUsageRuns: 3, p95LatencyMs: 1950,
      completeCostUsd: 0.003, partialCostUsd: 0.001, runsWithoutCompleteCost: 3,
    });

    // A length correction can succeed even when the run fails later.
    await audit(second.workspaceId, failure, "run.failed", corrected);
    expect(await readCampaignReliability(runtime)).toMatchObject({ correctionAttempts: 2, correctedRuns: 2 });
  });
});
