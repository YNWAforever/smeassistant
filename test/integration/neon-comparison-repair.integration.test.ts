import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { persistScanDiff } from "@sme-scanner/scan-engine";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";
import { snapshotRepository, snapshotComparisonContext } from "../../lib/repositories/snapshots";
import { buildTrendDiffDeps } from "../../lib/scan/execution-store";
import { buildSnapshot, classifyComparison } from "../../lib/workspace/snapshots";
import {
  repairMissingComparison,
  repairPendingComparisons,
} from "../../lib/workspace/repair-comparison";

const website = vi.hoisted(() => ({ runWebsiteChecks: vi.fn(() => { throw new Error("fixture forbids website transport"); }) }));
vi.mock("../../lib/website/checks", () => website);

describe.runIf(process.env.NEON_INTEGRATION === "1")("B08 scoped comparison and late repair", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query(
      "CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime",
    );
    await applyMigrations(owner);
    const url = new URL(fixture.databaseUrl);
    url.username = "fixture_runtime";
    url.password = "fixture-only";
    runtime = new Pool({ connectionString: url.href });
  });

  beforeEach(async () => {
    website.runWebsiteChecks.mockClear();
    await runtime.query(
      `DELETE FROM action_measurements; DELETE FROM action_applications; DELETE FROM output_versions;
       DELETE FROM deliveries; DELETE FROM workspace_usage; DELETE FROM workspace_notifications;
       DELETE FROM mail_outbox; DELETE FROM notification_events; DELETE FROM scan_diffs;
       DELETE FROM scan_snapshots; DELETE FROM actions; DELETE FROM audit_events;
       DELETE FROM audit_jobs; DELETE FROM locations; DELETE FROM workspaces`,
    );
  });

  afterAll(async () => {
    await Promise.all([owner?.end(), runtime?.end()]);
    fixture?.stop();
  });

  async function workspace(slug: string) {
    return (await runtime.query("INSERT INTO workspaces(slug,market) VALUES($1,'hk') RETURNING id", [slug])).rows[0].id as string;
  }

  async function location(ws: string, slug = "branch", placeId = "place-1") {
    return (await runtime.query(
      "INSERT INTO locations(workspace_id,slug,name,place_id) VALUES($1,$2,'Fixture',$3) RETURNING id",
      [ws, slug, placeId],
    )).rows[0].id as string;
  }

  async function scan(input: {
    id?: string; ws: string | null; loc?: string | null; place?: string | null;
    created: string; completed?: string | null; status?: string; scoring?: string;
    raw?: unknown; modules?: unknown; region?: string;
  }) {
    return (await runtime.query(
      `INSERT INTO audit_jobs(id,business_name,workspace_id,location_id,place_id,region,status,
         created_at,completed_at,scoring_version,overall_score,score_coverage,raw_data,module_results)
       VALUES(COALESCE($1::uuid,gen_random_uuid()),'Fixture',$2,$3,$4,$5,$6,$7,$8,$9,
         60,0.5,$10::jsonb,$11::jsonb) RETURNING id`,
      [
        input.id ?? null, input.ws, input.loc ?? null, input.place ?? null, input.region ?? "hk",
        input.status ?? "done", input.created, input.completed ?? input.created,
        input.scoring ?? "2026-08-16", JSON.stringify(input.raw ?? { gbp: { rating: 4.5 } }),
        JSON.stringify(input.modules ?? { gbp: { status: "measured", score: 60, confidence: "high" } }),
      ],
    )).rows[0].id as string;
  }

  const baseRaw = { gbp: { rating: 4.4, reviews_count: 1, reviews: [{ time: "2026-12-01T00:00:00Z", owner_response: null }] } };
  const headRaw = { gbp: { rating: 4.7, reviews_count: 1, reviews: [{ time: "2026-12-18T00:00:00Z", owner_response: "Acknowledged" }] } };
  const checks = { evaluated: 15, passed: 9, results: [{ key: "faq_schema" as const, pass: false }] };

  async function task(ws: string, loc: string) {
    return (await runtime.query(
      `INSERT INTO actions(workspace_id,location_id,template_key,title,summary,evidence,priority,
         priority_score,priority_factors,effort_minutes,capability,dedupe_key,action_state,created_at)
       VALUES($1,$2,'review-response','{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'urgent',1,'[]'::jsonb,
         10,'Live',gen_random_uuid()::text,'in_progress','2026-12-19T00:00:00Z') RETURNING id`,
      [ws, loc],
    )).rows[0].id as string;
  }

  it("QA34 scopes owned discovery before LIMIT and keeps anonymous candidates separate", async () => {
    const ws = await workspace("owned"), other = await workspace("foreign-work");
    const loc = await location(ws), foreign = await location(other, "other-branch");
    const a = await scan({ ws, loc, place: "place-1", created: "2026-12-01T00:00:00Z" });
    let latestAnonymous: string | null = null;
    for (let index = 0; index < 13; index += 1) {
      latestAnonymous = await scan({ ws: null, place: "place-1",
        created: new Date(Date.parse("2026-12-02T00:00:00Z") + index * 3_600_000).toISOString() });
    }
    for (let index = 0; index < 13; index += 1) {
      await scan({ ws: other, loc: foreign, place: "place-1",
        created: new Date(Date.parse("2026-12-03T00:00:00Z") + index * 3_600_000).toISOString() });
    }
    const c = await scan({ ws, loc, place: "place-1", created: "2026-12-10T00:00:00Z" });

    const candidates = await buildTrendDiffDeps(runtime, c).listCandidates("place-1");
    expect(candidates.map((row) => row.id)).toEqual([a]);
    expect(await persistScanDiff(c, buildTrendDiffDeps(runtime, c))).toEqual({ stored: true });
    expect((await runtime.query("SELECT base_job_id FROM scan_diffs WHERE head_job_id=$1", [c])).rows[0])
      .toEqual({ base_job_id: a });

    const anonymousHead = await scan({ ws: null, place: "place-1", created: "2026-12-11T00:00:00Z" });
    expect(await persistScanDiff(anonymousHead, buildTrendDiffDeps(runtime, anonymousHead))).toEqual({ stored: true });
    expect((await runtime.query("SELECT base_job_id FROM scan_diffs WHERE head_job_id=$1", [anonymousHead])).rows[0])
      .toEqual({ base_job_id: latestAnonymous });
    expect((await runtime.query("SELECT workspace_id,location_id FROM audit_jobs WHERE id=$1", [anonymousHead])).rows[0])
      .toEqual({ workspace_id: null, location_id: null });
  });

  it("QA34 breaks equal-timestamp ties deterministically by job id", async () => {
    const ws = await workspace("tie"), loc = await location(ws);
    const low = "00000000-0000-4000-8000-000000000001";
    const high = "00000000-0000-4000-8000-000000000002";
    const head = "00000000-0000-4000-8000-000000000003";
    await scan({ id: low, ws, loc, place: "tie-place", created: "2026-12-01T00:00:00Z" });
    await scan({ id: high, ws, loc, place: "tie-place", created: "2026-12-01T00:00:00Z" });
    await scan({ id: head, ws, loc, place: "tie-place", created: "2026-12-02T00:00:00Z" });
    expect((await buildTrendDiffDeps(runtime, head).listCandidates("tie-place")).map((row) => row.id)).toEqual([high, low]);
  });

  it("QA35 reports first scan, missing place, pending base and incompatible versions from stored rows", async () => {
    const ws = await workspace("states");
    const now = new Date("2026-12-10T01:00:00Z");
    const locFirst = await location(ws, "first"), locNoPlace = await location(ws, "no-place"),
      locPending = await location(ws, "pending"), locIncompatible = await location(ws, "incompatible");
    const firstJob = await scan({ ws, loc: locFirst, place: "place-1", created: "2026-12-10T00:00:00Z", raw: baseRaw });
    const first = await buildSnapshot(snapshotRepository(runtime), firstJob, { persistedOnly: true, now });
    const firstContext = await snapshotComparisonContext(runtime, { workspaceId: ws, locationId: locFirst, jobId: firstJob });
    expect(classifyComparison({ head: first, diff: null, context: firstContext }).kind).toBe("first_scan");

    const noPlaceJob = await scan({ ws, loc: locNoPlace, place: null, created: "2026-12-11T00:00:00Z", raw: baseRaw });
    const noPlace = await buildSnapshot(snapshotRepository(runtime), noPlaceJob, { persistedOnly: true, now });
    const noPlaceContext = await snapshotComparisonContext(runtime, { workspaceId: ws, locationId: locNoPlace, jobId: noPlaceJob });
    expect(classifyComparison({ head: noPlace, diff: null, context: noPlaceContext }).kind).toBe("no_place");

    await scan({ ws, loc: locPending, place: "place-1", created: "2026-12-01T00:00:00Z", raw: baseRaw });
    const pendingBaseJob = await scan({ ws, loc: locPending, place: "place-1", created: "2026-12-12T00:00:00Z", raw: headRaw });
    await buildSnapshot(snapshotRepository(runtime), pendingBaseJob, { persistedOnly: true, now });
    const pending = await repairMissingComparison(pendingBaseJob, { db: runtime, scope: { workspaceId: ws, locationId: locPending } });
    expect(pending).toMatchObject({ repaired: false, state: { kind: "pending_base" }, snapshotId: null });
    expect((await runtime.query("SELECT count(*)::int AS n FROM scan_diffs WHERE head_job_id=$1", [pendingBaseJob])).rows[0].n).toBe(0);

    const baseVersionJob = await scan({ ws, loc: locIncompatible, place: "place-1", created: "2026-12-01T00:00:00Z", raw: baseRaw });
    await buildSnapshot(snapshotRepository(runtime), baseVersionJob, { persistedOnly: true, now });
    const nextJob = await scan({ ws, loc: locIncompatible, place: "place-1", created: "2026-12-13T00:00:00Z", raw: headRaw, scoring: "other-version" });
    await buildSnapshot(snapshotRepository(runtime), nextJob, { persistedOnly: true, now });
    const incompatible = await repairMissingComparison(nextJob, { db: runtime, scope: { workspaceId: ws, locationId: locIncompatible } });
    expect(incompatible).toMatchObject({ state: { kind: "incompatible", reason: "SCORING_VERSION_MISMATCH" } });
    expect((await runtime.query("SELECT comparable,incomparable_reason FROM scan_diffs WHERE head_job_id=$1", [nextJob])).rows[0])
      .toEqual({ comparable: false, incomparable_reason: "SCORING_VERSION_MISMATCH" });
  });

  it("QA36 repairs a late diff twice without replaying job effects or altering stored evidence", async () => {
    const ws = await workspace("late"), loc = await location(ws);
    const baseJob = await scan({ ws, loc, place: "place-1", created: "2026-12-10T00:00:00Z", raw: baseRaw });
    const headJob = await scan({ ws, loc, place: "place-1", created: "2026-12-20T00:00:00Z", completed: "2026-12-20T01:00:00Z", raw: headRaw });
    const repo = snapshotRepository(runtime);
    const base = await buildSnapshot(repo, baseJob, { persistedOnly: true, websiteChecks: checks, now: new Date("2026-12-10T01:00:00Z") });
    const head = await buildSnapshot(repo, headJob, { persistedOnly: true, websiteChecks: checks, now: new Date("2026-12-20T01:00:00Z") });
    const action = await task(ws, loc);
    const before = (await runtime.query(
      `SELECT id,observed_at::text,created_at::text,metrics,website_checks,module_states,comparable_to,diff_id
       FROM scan_snapshots WHERE id=$1`, [head.id],
    )).rows[0];
    expect(before).toMatchObject({ comparable_to: null, diff_id: null });
    const count = async () => (await runtime.query(
      `SELECT (SELECT count(*)::int FROM scan_snapshots) AS snapshots,
         (SELECT count(*)::int FROM actions) AS actions,
         (SELECT count(*)::int FROM action_measurements) AS measurements,
         (SELECT count(*)::int FROM deliveries) AS deliveries,
         (SELECT count(*)::int FROM workspace_usage) AS usage,
         (SELECT count(*)::int FROM workspace_notifications) AS notifications,
         (SELECT count(*)::int FROM notification_events) AS notification_events,
         (SELECT count(*)::int FROM mail_outbox) AS mail,
         (SELECT count(*)::int FROM audit_events) AS audits`,
    )).rows[0];
    const effects = await count();

    expect(await persistScanDiff(headJob, buildTrendDiffDeps(runtime, headJob))).toEqual({ stored: true });
    expect(website.runWebsiteChecks).not.toHaveBeenCalled();
    const repair = () => repairMissingComparison(headJob, { db: runtime, scope: { workspaceId: ws, locationId: loc } });
    const concurrent = await Promise.all([repair(), repair()]);
    expect(concurrent.filter(outcome => outcome.repaired)).toMatchObject([{ state: { kind: "ready" }, snapshotId: head.id }]);
    expect(await repair()).toMatchObject({ repaired: false, state: { kind: "ready" }, snapshotId: head.id });

    const diffId = (await runtime.query("SELECT id FROM scan_diffs WHERE head_job_id=$1", [headJob])).rows[0].id as string;
    const after = (await runtime.query(
      `SELECT id,observed_at::text,created_at::text,metrics,website_checks,module_states,comparable_to,diff_id
       FROM scan_snapshots WHERE id=$1`, [head.id],
    )).rows[0];
    expect(after).toEqual({ ...before, comparable_to: base.id, diff_id: diffId });
    expect(await count()).toEqual({ ...effects, measurements: 1 });
    expect(await runtime.query("SELECT action_id,metric_key FROM action_measurements WHERE action_id=$1", [action])).toMatchObject({
      rows: [{ action_id: action, metric_key: "window.v2:gbp.response_rate_pct" }],
    });
    expect(website.runWebsiteChecks).not.toHaveBeenCalled();
  });

  it("QA36 rechecks the live member role and branch before an explicit repair", async () => {
    const ws = await workspace("actor-scope");
    const loc = await location(ws), elsewhere = await location(ws, "elsewhere");
    const baseline = await scan({ ws, loc, place: "place-1", created: "2026-12-10T00:00:00Z" });
    const head = await scan({ ws, loc, place: "place-1", created: "2026-12-20T00:00:00Z" });
    await buildSnapshot(snapshotRepository(runtime), baseline, { persistedOnly: true });
    await buildSnapshot(snapshotRepository(runtime), head, { persistedOnly: true });
    const actorId = (await runtime.query<{ id: string }>("INSERT INTO app_users(email) VALUES('comparison-fixture@example.test') RETURNING id")).rows[0].id;
    const repair = () => repairMissingComparison(head, { db: runtime, scope: { workspaceId: ws, locationId: loc, actorId } });
    await runtime.query(`INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at)
      VALUES($1,$2,'comparison-fixture@example.test','viewer',now())`, [ws, actorId]);
    expect(await repair()).toMatchObject({ repaired: false, state: { kind: "failed", reason: "forbidden" } });
    await runtime.query("UPDATE workspace_members SET role='manager',location_scope=ARRAY[$3::uuid] WHERE workspace_id=$1 AND user_id=$2", [ws, actorId, elsewhere]);
    expect(await repair()).toMatchObject({ repaired: false, state: { kind: "failed", reason: "forbidden" } });
    await runtime.query("UPDATE workspace_members SET accepted_at=NULL WHERE workspace_id=$1 AND user_id=$2", [ws, actorId]);
    expect(await repair()).toMatchObject({ repaired: false, state: { kind: "failed", reason: "forbidden" } });
    expect((await runtime.query("SELECT id FROM scan_diffs WHERE head_job_id=$1", [head])).rows).toEqual([]);
    await runtime.query("UPDATE workspace_members SET accepted_at=now(),location_scope=ARRAY[$3::uuid] WHERE workspace_id=$1 AND user_id=$2", [ws, actorId, loc]);
    expect(await repair()).toMatchObject({ repaired: true, state: { kind: "ready" } });
  });

  it("rejects forged cross-workspace scope and bounds batch repair to authorized locations", async () => {
    const ws = await workspace("scope"), other = await workspace("other");
    const own = await location(ws, "own"), sibling = await location(ws, "sibling"), foreign = await location(other, "foreign");
    const forgedHead = await scan({ ws, loc: foreign, place: "place-1", created: "2026-12-10T00:00:00Z", raw: headRaw });
    await runtime.query(
      `INSERT INTO scan_snapshots(job_id,workspace_id,location_id,market,observed_at,coverage,module_states,metrics)
       VALUES($1,$2,$3,'hk','2026-12-10T01:00:00Z',0.5,'{}'::jsonb,'{}'::jsonb)`,
      [forgedHead, ws, foreign],
    );
    expect(await snapshotComparisonContext(runtime, { workspaceId: ws, locationId: foreign, jobId: forgedHead })).toBeNull();
    expect(await repairMissingComparison(forgedHead, { db: runtime, scope: { workspaceId: ws, locationId: foreign } }))
      .toMatchObject({ repaired: false, state: { kind: "failed", reason: "scope_mismatch" }, snapshotId: null });
    expect((await runtime.query("SELECT count(*)::int AS n FROM scan_diffs WHERE head_job_id=$1", [forgedHead])).rows[0].n).toBe(0);

    const pending = async (loc: string, created: string) => {
      const base = await scan({ ws, loc, place: "place-1", created: "2026-12-01T00:00:00Z", raw: baseRaw });
      await buildSnapshot(snapshotRepository(runtime), base, { persistedOnly: true });
      const head = await scan({ ws, loc, place: "place-1", created, raw: headRaw });
      await buildSnapshot(snapshotRepository(runtime), head, { persistedOnly: true });
      return head;
    };
    const allowedHead = await pending(own, "2026-12-20T00:00:00Z");
    const deniedHead = await pending(sibling, "2026-12-21T00:00:00Z");
    const batch = await repairPendingComparisons(runtime, {
      limit: 1, scope: { workspaceId: ws, allowedLocationIds: [own] },
    });
    expect(batch.results).toMatchObject([{ jobId: allowedHead, outcome: { repaired: true, state: { kind: "ready" } } }]);
    expect((await runtime.query("SELECT diff_id FROM scan_snapshots WHERE job_id=$1", [allowedHead])).rows[0].diff_id).not.toBeNull();
    expect((await runtime.query("SELECT diff_id FROM scan_snapshots WHERE job_id=$1", [deniedHead])).rows[0].diff_id).toBeNull();
  });
});
