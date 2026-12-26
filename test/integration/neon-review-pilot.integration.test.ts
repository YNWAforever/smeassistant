import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Membership } from "../../lib/auth";
import { GBP_SCOPE_REQUIRED } from "../../lib/oauth/google-connection";
import { reconcileDelivery } from "../../lib/publishing/reconcile";
import { replyPilotAvailable, replyPilotFetch } from "../../lib/publishing/reply-pilot-transport";
import { withPilotAccess } from "../../lib/publishing/review-pilot";
import type { ReviewSelection } from "../../lib/publishing/review-selection";
import { runPublish } from "../../lib/publishing/run-publish";
import { artifactRepository } from "../../lib/repositories/artifacts";
import { brandRepository } from "../../lib/repositories/brand";
import {
  approveBoundReview, beginBoundReview, boundReview, createBoundReviewDraft,
  markPilotWrite, pilotSettlementRepository, reviewChoiceContext, type BoundReviewDecision,
} from "../../lib/repositories/review-bindings";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

const state = vi.hoisted(() => ({
  pool: null as Pool | null,
  membership: null as Membership | null,
}));
vi.mock("../../lib/db/client", () => ({
  getPool: () => {
    if (!state.pool) throw new Error("owned_review_fixture_required");
    return state.pool;
  },
}));
vi.mock("../../lib/auth", async (original) => ({
  ...(await original<typeof import("../../lib/auth")>()),
  authorizeWorkspaceRequest: async ({ id }: { id: string }) => {
    const membership = state.membership;
    return membership?.workspaceId === id && membership.role === "owner"
      ? { ok: true, membership, user: { id: membership.userId, email: membership.email, verified: true } }
      : { ok: false, status: 403, code: "forbidden" };
  },
}));
vi.mock("../../lib/publishing/limits", () => ({
  consumePublishLimits: async () => ({ allowed: true }),
}));

const REVISION = "2026-12-25T09:00:00Z";
const REPLY_TIME = "2026-12-25T10:00:00Z";
const ANSWER = "Thank you for sharing your feedback.";
const ENV = {
  NODE_ENV: "test",
  SCAN_SOURCES: "fixture",
  SME_TEST_IDENTITY: "owned-local",
  SME_TEST_IDENTITY_SECRET: Buffer.alloc(32, 5).toString("hex"),
  SME_TEST_GBP_REPLY_ORIGIN: "http://127.0.0.1:43107",
  OAUTH_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  GBP_REPLY_PUBLISH_ENABLED: "true",
};

function fixtureGoogle(reviewName: string, placeId: string) {
  const methods: string[] = [];
  const reads: Array<"empty" | 403 | 404 | "different-target"> = [];
  const remote = {
    reply: null as string | null,
    revision: REVISION,
    putOutcome: "ok" as "ok" | "timeout" | 429 | 500,
    beforeReviewRead: null as (() => Promise<void>) | null,
  };
  const send: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== ENV.SME_TEST_GBP_REPLY_ORIGIN || !url.pathname.startsWith("/fixture/google-reply/")) {
      throw new Error("unexpected_review_fixture_origin");
    }
    const path = url.pathname.slice("/fixture/google-reply".length);
    const method = init?.method ?? "GET";
    methods.push(method);
    if (method === "GET" && path === "/v1/accounts") return Response.json({ accounts: [{ name: "accounts/1" }] });
    if (method === "GET" && path === "/v1/accounts/1/locations") {
      return Response.json({ locations: [{ name: "locations/2", metadata: { placeId } }] });
    }
    if (method === "PUT" && path === `/v4/${reviewName}/reply`) {
      const { comment } = JSON.parse(String(init?.body)) as { comment: string };
      if (remote.putOutcome === 429) return new Response(null, { status: 429 });
      remote.reply = comment;
      if (remote.putOutcome === "timeout") throw new DOMException("fixture timeout", "TimeoutError");
      return new Response(null, { status: remote.putOutcome === 500 ? 500 : 204 });
    }
    if (method !== "GET" || path !== `/v4/${reviewName}`) throw new Error("unexpected_review_fixture_request");
    await remote.beforeReviewRead?.();
    const next = reads.shift();
    if (typeof next === "number") return new Response(null, { status: next });
    return Response.json({
      name: next === "different-target" ? "accounts/1/locations/2/reviews/other" : reviewName,
      updateTime: remote.revision,
      starRating: remote.revision === REVISION ? "TWO" : "THREE",
      ...(remote.reply && next !== "empty" ? { reviewReply: { comment: remote.reply, updateTime: REPLY_TIME } } : {}),
    });
  };
  return { methods, reads, remote, send };
}

describe.runIf(process.env.NEON_INTEGRATION === "1")("B09/B10 owned managed review pilot", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;
  let actorId: string;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await applyMigrations(owner);
    await owner.query("CREATE ROLE review_pilot_login LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");
    const url = new URL(fixture.databaseUrl);
    url.username = "review_pilot_login";
    url.password = "fixture-only";
    runtime = new Pool({ connectionString: url.href, max: 6, connectionTimeoutMillis: 10_000, statement_timeout: 25_000 });
    state.pool = runtime;
    actorId = (await runtime.query<{ id: string }>(
      "INSERT INTO app_users(email) VALUES('review-pilot@example.test') RETURNING id",
    )).rows[0]!.id;
  });

  beforeEach(() => {
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubGlobal("fetch", async () => { throw new Error("unmocked_review_transport"); });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    state.membership = null;
  });
  afterAll(async () => {
    state.pool = null;
    await Promise.all([runtime?.end(), owner?.end()]);
    fixture?.stop();
  });

  function insertConnection(workspaceId: string) {
    return runtime.query<{ id: string }>(
      `INSERT INTO oauth_connections(workspace_id,provider,access_token_encrypted,scopes,status)
       VALUES($1,'google_gbp','sealed-fixture',ARRAY[$2]::text[],'active') RETURNING id`,
      [workspaceId, GBP_SCOPE_REQUIRED],
    ).then(({ rows }) => rows[0]!.id);
  }

  function saveFacts(workspaceId: string, expectedRevisionId: string | null, facts: Record<string, string>) {
    return brandRepository(runtime).saveBrandRevision({
      workspaceId, actorId, expectedRevisionId,
      profile: { voice: "warm", approved_claims: [], prohibited_terms: [], languages: ["en"], facts },
    });
  }

  async function seed() {
    const workspaceSlug = `review-${randomUUID().slice(0, 12)}`;
    const workspaceId = (await runtime.query<{ id: string }>(
      "INSERT INTO workspaces(slug,market,tier,timezone) VALUES($1,'hk','lite','Asia/Hong_Kong') RETURNING id", [workspaceSlug],
    )).rows[0]!.id;
    const placeId = `fixture-place-${randomUUID()}`;
    const locationId = (await runtime.query<{ id: string }>(
      "INSERT INTO locations(workspace_id,slug,name,place_id) VALUES($1,'primary','Primary',$2) RETURNING id",
      [workspaceId, placeId],
    )).rows[0]!.id;
    const email = "review-pilot@example.test";
    await runtime.query(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,'owner',now())",
      [workspaceId, actorId, email],
    );
    const connectionId = await insertConnection(workspaceId);
    const actionId = (await runtime.query<{ id: string }>(
      `INSERT INTO actions(workspace_id,location_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key)
       VALUES($1,$2,'review-response','{}','{}','{}','high',50,'[]',10,'Live',$3) RETURNING id`,
      [workspaceId, locationId, randomUUID()],
    )).rows[0]!.id;
    const scope = { workspaceId, locationId, actionId };
    state.membership = { workspaceId, workspaceSlug, userId: actorId, email, role: "owner", locationScope: null };
    return {
      scope, workspaceSlug, connectionId, placeId,
      reviewName: `accounts/1/locations/2/reviews/r-${randomUUID()}`,
    };
  }
  type Fixture = Awaited<ReturnType<typeof seed>>;

  async function select(fixture: Fixture, expiresAt = Date.now() + 20 * 60_000): Promise<ReviewSelection> {
    const context = await reviewChoiceContext(fixture.scope, actorId, runtime);
    if (!context) throw new Error("fixture_review_scope_missing");
    return { ...context, kind: "local-gbp-review-selection", reviewName: fixture.reviewName, reviewRevision: REVISION, expiresAt };
  }
  async function draft(fixture: Fixture, body = ANSWER): Promise<BoundReviewDecision & { versionNo: number }> {
    const version = await createBoundReviewDraft(await select(fixture), body, runtime);
    const binding = await boundReview(version.versionId, runtime);
    if (!binding) throw new Error("fixture_binding_missing");
    return { ...version, binding, scope: fixture.scope, actorId };
  }
  async function approved(fixture: Fixture) {
    const decision = await draft(fixture);
    expect(await approveBoundReview({ ...decision, comment: null }, runtime)).toMatchObject({ kind: "approved" });
    return decision;
  }
  async function effects(fixture: Fixture) {
    return (await runtime.query<{
      usage: number; deliveries: number; counts: number; published: number; notices: number; terminal_audits: number;
    }>(`SELECT
      (SELECT coalesce(sum(approved_deliveries),0)::int FROM workspace_usage WHERE workspace_id=$1) AS usage,
      (SELECT count(*)::int FROM deliveries WHERE workspace_id=$1) AS deliveries,
      (SELECT count(*)::int FROM deliveries WHERE workspace_id=$1 AND counted) AS counts,
      (SELECT count(*)::int FROM deliveries WHERE workspace_id=$1 AND state='published') AS published,
      (SELECT count(*)::int FROM workspace_notifications WHERE workspace_id=$1) AS notices,
      (SELECT count(*)::int FROM audit_events WHERE workspace_id=$1 AND event='delivery.published') AS terminal_audits`,
    [fixture.scope.workspaceId])).rows[0]!;
  }
  async function versions(fixture: Fixture) {
    return (await runtime.query(
      "SELECT id,version_no,approval_state,delivery_state FROM output_versions WHERE action_id=$1 ORDER BY version_no",
      [fixture.scope.actionId],
    )).rows;
  }
  async function persistedDelivery(deliveryId: string) {
    return (await runtime.query(
      `SELECT state,counted,provider_receipt,verified_at,failure_reason,payload->>'pilot_write_started_at' AS write_started_at
       FROM deliveries WHERE id=$1`, [deliveryId],
    )).rows[0];
  }
  function marker(fixture: Fixture, decision: BoundReviewDecision, deliveryId: string) {
    return {
      deliveryId, versionId: decision.versionId, actorId,
      workspaceId: fixture.scope.workspaceId, locationId: fixture.scope.locationId, connectionId: fixture.connectionId,
    };
  }
  async function publish(decision: BoundReviewDecision & { versionNo: number }, key = randomUUID(), reviewName = decision.binding.review_name) {
    const { POST } = await import("../../app/api/versions/[versionId]/publish/route");
    return POST(new Request("https://fixture.test/publish", {
      method: "POST",
      body: JSON.stringify({ idempotencyKey: key, reviewName, confirmVersionNo: decision.versionNo }),
    }), { params: Promise.resolve({ versionId: decision.versionId }) });
  }
  async function status(deliveryId: string) {
    const { POST } = await import("../../app/api/deliveries/[deliveryId]/reconcile/route");
    return (await POST(new Request("https://fixture.test/reconcile", { method: "POST" }), {
      params: Promise.resolve({ deliveryId }),
    })).json();
  }
  async function begin(decision: BoundReviewDecision, key = randomUUID()) {
    return beginBoundReview({ ...decision, targetRef: decision.binding.review_name, idempotencyKey: key }, runtime);
  }

  it("QA41 rolls back the version, prior supersession and audit if its immutable binding insert fails", async () => {
    const fixture = await seed();
    const first = await draft(fixture);
    const next = await select(fixture);
    expect(next.baseVersionId).toBe(first.versionId);
    await expect(runtime.query("UPDATE review_reply_bindings SET review_revision='changed' WHERE version_id=$1", [first.versionId]))
      .rejects.toMatchObject({ code: "42501" });
    await owner.query(`CREATE FUNCTION fixture_review_binding_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture_binding_insert_failed'; END; $$;
      CREATE TRIGGER fixture_review_binding_failure BEFORE INSERT ON review_reply_bindings
      FOR EACH ROW EXECUTE FUNCTION fixture_review_binding_failure()`);
    try {
      await expect(createBoundReviewDraft(next, "Edited fixture answer.", runtime)).rejects.toThrow("fixture_binding_insert_failed");
    } finally {
      await owner.query("DROP TRIGGER fixture_review_binding_failure ON review_reply_bindings; DROP FUNCTION fixture_review_binding_failure()");
    }
    expect(await versions(fixture)).toEqual([{
      id: first.versionId, version_no: 1, approval_state: "draft", delivery_state: "not_requested",
    }]);
    expect((await runtime.query("SELECT version_id FROM review_reply_bindings WHERE workspace_id=$1", [fixture.scope.workspaceId])).rows)
      .toEqual([{ version_id: first.versionId }]);
    expect((await runtime.query("SELECT entity_id FROM audit_events WHERE event='version.created' AND workspace_id=$1", [fixture.scope.workspaceId])).rows)
      .toEqual([{ entity_id: first.versionId }]);
  });

  it("QA41 serializes ordinary and bound edits from one base, and refuses the stale approval and intent", async () => {
    const fixture = await seed();
    const first = await approved(fixture);
    const choice = await select(fixture);
    const attempts = await Promise.allSettled([
      createBoundReviewDraft(choice, "Bound successor.", runtime),
      artifactRepository(runtime).createOutputVersion({
        actionId: fixture.scope.actionId, actor: actorId, authorType: "user", actionRunId: null,
        body: "Ordinary successor.", alt: null, meta: {}, baseVersionId: first.versionId,
      }),
    ]);
    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    const refused = attempts.find((attempt) => attempt.status === "rejected");
    expect(refused?.reason).toMatchObject({ message: /^(version_changed|version_conflict)$/ });
    const history = await versions(fixture);
    expect(history).toMatchObject([
      { id: first.versionId, version_no: 1, approval_state: "approved" },
      { version_no: 2, approval_state: "draft", delivery_state: "not_requested" },
    ]);
    const nextBinding = await boundReview(history[1].id, runtime);
    if (attempts[0].status === "fulfilled") expect(nextBinding).toMatchObject({ review_name: fixture.reviewName });
    else expect(nextBinding).toBeNull();
    await expect(createBoundReviewDraft(choice, "Late fixture result.", runtime)).rejects.toMatchObject({ code: "version_changed" });
    await expect(approveBoundReview({ ...first, comment: null }, runtime)).rejects.toMatchObject({ code: "version_changed" });
    await expect(begin(first)).rejects.toMatchObject({ code: "version_changed" });
    expect(await effects(fixture)).toMatchObject({ usage: 0, deliveries: 0, notices: 0 });
  });

  it("QA41 a removed confirmed fact or expired choice prevents approval/begin without altering the frozen binding", async () => {
    const fixture = await seed();
    const { workspaceId } = fixture.scope;
    const original = await saveFacts(workspaceId, null, { contact: "Fixture confirmed contact" });
    const first = await draft(fixture);
    expect(first.binding.facts_revision_id).toBe(original.revisionId);
    await expect(runtime.query("SELECT public.approve_output_version($1,$2,NULL)", [first.versionId, actorId]))
      .rejects.toMatchObject({ code: "P0001", message: "review_binding_changed" });
    const refreshed = await saveFacts(workspaceId, original.revisionId, {});
    await expect(approveBoundReview({ ...first, comment: null }, runtime)).rejects.toMatchObject({ code: "review_binding_changed" });
    await expect(createBoundReviewDraft(await select(fixture, Date.now() - 1), ANSWER, runtime))
      .rejects.toMatchObject({ code: "review_binding_changed" });
    expect(await boundReview(first.versionId, runtime)).toEqual(first.binding);

    const second = await approved(fixture);
    expect(second.binding.facts_revision_id).toBe(refreshed.revisionId);
    await owner.query("UPDATE review_reply_bindings SET expires_at=now()-interval '1 second' WHERE version_id=$1", [second.versionId]);
    await expect(begin(second)).rejects.toMatchObject({ code: "review_binding_changed" });
    expect(await versions(fixture)).toMatchObject([
      { approval_state: "superseded" }, { approval_state: "approved", delivery_state: "export_ready" },
    ]);
    expect(await effects(fixture)).toMatchObject({ usage: 0, deliveries: 0, notices: 0 });
  });

  it("QA43 parallel tabs share one intent and one PUT; that key cannot be reused against another target", async () => {
    const fixture = await seed();
    const decision = await approved(fixture);
    const google = fixtureGoogle(fixture.reviewName, fixture.placeId);
    vi.stubGlobal("fetch", google.send);
    const key = randomUUID();
    const responses = await Promise.all([publish(decision, key), publish(decision, key)]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const receipts = await Promise.all(responses.map((response) => response.json()));
    expect(receipts[1].deliveryId).toBe(receipts[0].deliveryId);
    expect(receipts.some((receipt) => receipt.state === "published")).toBe(true);
    expect(google.methods.filter((method) => method === "PUT")).toHaveLength(1);
    expect(await effects(fixture)).toEqual({ usage: 1, deliveries: 1, counts: 1, published: 1, notices: 1, terminal_audits: 1 });
    expect(await persistedDelivery(receipts[0].deliveryId)).toMatchObject({
      write_started_at: expect.any(String), verified_at: expect.any(Date),
      provider_receipt: { review_name: fixture.reviewName, reply_update_time: REPLY_TIME },
    });
    const notice = (await runtime.query(
      "SELECT user_id,href FROM workspace_notifications WHERE workspace_id=$1", [fixture.scope.workspaceId],
    )).rows;
    expect(notice).toEqual([{
      user_id: actorId,
      href: `/owner/${fixture.workspaceSlug}/actions/${fixture.scope.actionId}?version=${decision.versionId}&location=primary`,
    }]);
    await expect(begin(decision)).rejects.toMatchObject({ code: "already_publishing" });

    const wrongTarget = await publish(decision, key, "accounts/1/locations/2/reviews/other");
    expect(wrongTarget.status).toBe(409);
    expect(await wrongTarget.json()).toEqual({ error: "unbound_target" });
    const other = await seed();
    const otherDecision = await approved(other);
    const otherGoogle = fixtureGoogle(other.reviewName, other.placeId);
    vi.stubGlobal("fetch", otherGoogle.send);
    const conflict = await publish(otherDecision, key);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "idempotency_key_conflict" });
    expect(otherGoogle.methods).toEqual(["GET", "GET"]);
    expect(await effects(other)).toMatchObject({ usage: 0, deliveries: 0, notices: 0 });
  });

  it("QA43 grants the scoped write marker to one contender and never rewrites it", async () => {
    const fixture = await seed();
    const decision = await approved(fixture);
    const { deliveryId } = await begin(decision);
    const input = marker(fixture, decision, deliveryId);
    for (const field of ["versionId", "workspaceId", "locationId", "connectionId", "actorId"] as const) {
      expect(await markPilotWrite({ ...input, [field]: randomUUID() }, runtime)).toBe(false);
    }
    expect((await persistedDelivery(deliveryId)).write_started_at).toBeNull();
    const contenders = await Promise.all([markPilotWrite(input, runtime), markPilotWrite(input, runtime)]);
    expect(contenders.sort()).toEqual([false, true]);
    const written = (await persistedDelivery(deliveryId)).write_started_at;
    expect(written).toEqual(expect.any(String));
    expect(await markPilotWrite(input, runtime)).toBe(false);
    expect((await persistedDelivery(deliveryId)).write_started_at).toBe(written);
    expect(await effects(fixture)).toEqual({ usage: 0, deliveries: 1, counts: 0, published: 0, notices: 0, terminal_audits: 0 });
  });

  it("QA41/46 removing a confirmed fact after begin prevents the mark and any PUT", async () => {
    const fixture = await seed();
    const { workspaceId } = fixture.scope;
    const original = await saveFacts(workspaceId, null, { contact: "Fixture confirmed contact" });
    const decision = await approved(fixture);
    const { deliveryId } = await begin(decision);
    await saveFacts(workspaceId, original.revisionId, {});
    const google = fixtureGoogle(fixture.reviewName, fixture.placeId);
    const transport = replyPilotFetch(ENV, google.send);
    if (!transport) throw new Error("fixture_transport_unavailable");
    const result = await runPublish({
      workspaceId, deliveryId, actorId, reviewName: fixture.reviewName, body: ANSWER, reviewRevision: REVISION,
    }, {
      repository: pilotSettlementRepository(runtime), fetchImpl: transport,
      withToken: (workspace, read) => withPilotAccess(workspace, fixture.connectionId, read),
      beforeWrite: () => markPilotWrite(marker(fixture, decision, deliveryId), runtime),
    });
    expect(result).toEqual({ state: "publishing", counted: false });
    expect(google.methods).toEqual(["GET"]);
    expect(await persistedDelivery(deliveryId)).toMatchObject({ write_started_at: null, provider_receipt: null });
    expect(await effects(fixture)).toMatchObject({ usage: 0, deliveries: 1, published: 0, notices: 0 });
  });

  it("QA44 a counted copy and a verified reply consume one total delivery", async () => {
    const fixture = await seed();
    const decision = await approved(fixture);
    expect(await artifactRepository(runtime).exportOutputVersion(decision.versionId, actorId, "copy", randomUUID()))
      .toMatchObject({ counted: true });
    const google = fixtureGoogle(fixture.reviewName, fixture.placeId);
    vi.stubGlobal("fetch", google.send);
    const response = await publish(decision);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ state: "published", counted: false, usage: { approved_deliveries: 1 } });
    expect(google.remote.reply).toBe(ANSWER);
    expect(await effects(fixture)).toEqual({ usage: 1, deliveries: 2, counts: 1, published: 1, notices: 1, terminal_audits: 1 });
  });

  it.each([
    ["identical", ANSWER, "already_present"],
    ["different", "A different fixture reply.", "already_replied"],
  ])("QA44 a %s existing answer is not a verified send", async (_label, previous, reason) => {
    const fixture = await seed();
    const decision = await approved(fixture);
    const google = fixtureGoogle(fixture.reviewName, fixture.placeId);
    google.remote.reply = previous;
    vi.stubGlobal("fetch", google.send);
    const response = await publish(decision);
    expect(response.status).toBe(200);
    const receipt = await response.json();
    expect(receipt).toMatchObject({ state: "failed", reason, counted: false });
    expect(google.methods).toEqual(["GET", "GET", "GET"]);
    expect(await persistedDelivery(receipt.deliveryId)).toMatchObject({
      write_started_at: null, provider_receipt: null, verified_at: null, failure_reason: reason,
    });
    expect(await effects(fixture)).toMatchObject({ usage: 0, counts: 0, published: 0, notices: 0 });
  });

  it("QA43/45 a lost PUT stays fenced through cooldown and inconclusive reads; concurrent checks settle once", async () => {
    const fixture = await seed();
    const decision = await approved(fixture);
    const google = fixtureGoogle(fixture.reviewName, fixture.placeId);
    google.remote.putOutcome = "timeout";
    vi.stubGlobal("fetch", google.send);
    const response = await publish(decision);
    expect(response.status).toBe(200);
    const pending = await response.json();
    expect(pending).toMatchObject({ state: "publishing", counted: false });
    const deliveryId: string = pending.deliveryId;
    expect(await persistedDelivery(deliveryId)).toMatchObject({ write_started_at: expect.any(String), state: "publishing" });
    const beforeCooldown = google.methods.length;
    expect(await status(deliveryId)).toMatchObject({ state: "publishing", reason: "too_soon" });
    expect(google.methods).toHaveLength(beforeCooldown);
    await owner.query("UPDATE deliveries SET created_at=now()-interval '61 seconds' WHERE id=$1", [deliveryId]);
    vi.stubEnv("GBP_REPLY_PUBLISH_ENABLED", "false");
    google.reads.push("empty", 404, "different-target");
    for (const reason of [undefined, undefined, "provider_unavailable"]) {
      expect(await status(deliveryId)).toMatchObject({ state: "publishing", counted: false, ...(reason && { reason }) });
      expect(await effects(fixture)).toMatchObject({ usage: 0, deliveries: 1, published: 0, notices: 0 });
    }
    await expect(begin(decision)).rejects.toMatchObject({ code: "already_publishing" });
    let entered = 0;
    let releaseReads: () => void = () => {};
    const bothReads = new Promise<void>((resolve) => { releaseReads = resolve; });
    google.remote.beforeReviewRead = async () => {
      entered += 1;
      if (entered === 2) releaseReads();
      await bothReads;
    };
    const checks = await Promise.all([status(deliveryId), status(deliveryId)]);
    for (const result of checks) expect(result).toMatchObject({ deliveryId, state: "published", counted: true });
    expect(entered).toBe(2);
    expect(google.methods.filter((method) => method === "PUT")).toHaveLength(1);
    expect(await effects(fixture)).toEqual({ usage: 1, deliveries: 1, counts: 1, published: 1, notices: 1, terminal_audits: 1 });
  });

  it("QA45 a deferred settlement failure rolls back receipt, usage, audit and notice; read-only retry succeeds", async () => {
    const fixture = await seed();
    const decision = await approved(fixture);
    const google = fixtureGoogle(fixture.reviewName, fixture.placeId);
    google.remote.putOutcome = "timeout";
    const transport = replyPilotFetch(ENV, google.send);
    if (!transport) throw new Error("fixture_transport_unavailable");
    const repository = pilotSettlementRepository(runtime);
    const { deliveryId } = await begin(decision);
    const deps = {
      repository, fetchImpl: transport, reviewRevision: REVISION,
      withToken: <T,>(workspaceId: string, read: (token: string) => Promise<T>) => withPilotAccess(workspaceId, fixture.connectionId, read),
      requireCurrentConnection: () => withPilotAccess(fixture.scope.workspaceId, fixture.connectionId, async () => {}),
      beforeWrite: () => markPilotWrite(marker(fixture, decision, deliveryId), runtime),
    };
    expect(await runPublish({
      workspaceId: fixture.scope.workspaceId, deliveryId, actorId, reviewName: fixture.reviewName, body: ANSWER, reviewRevision: REVISION,
    }, deps)).toEqual({ state: "publishing", counted: false });
    const delivery = await repository.getDelivery(deliveryId);
    if (!delivery) throw new Error("fixture_delivery_missing");
    await owner.query(`CREATE FUNCTION fixture_review_commit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture_review_commit_failed'; END; $$;
      CREATE CONSTRAINT TRIGGER fixture_review_commit_failure AFTER INSERT ON workspace_notifications
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fixture_review_commit_failure()`);
    try {
      expect(await reconcileDelivery(delivery, actorId, deps)).toEqual({ state: "publishing", counted: false, settledNow: false });
      expect(await persistedDelivery(deliveryId)).toMatchObject({
        state: "publishing", counted: false, provider_receipt: null, verified_at: null, write_started_at: expect.any(String),
      });
      expect(await versions(fixture)).toMatchObject([{ delivery_state: "publishing" }]);
      expect(await effects(fixture)).toEqual({ usage: 0, deliveries: 1, counts: 0, published: 0, notices: 0, terminal_audits: 0 });
    } finally {
      await owner.query("DROP TRIGGER fixture_review_commit_failure ON workspace_notifications; DROP FUNCTION fixture_review_commit_failure()");
    }
    expect(await reconcileDelivery(delivery, actorId, deps)).toEqual({ state: "published", counted: true, settledNow: true });
    expect(await reconcileDelivery(delivery, actorId, deps)).toEqual({ state: "published", counted: true, settledNow: false });
    expect(google.methods).toEqual(["GET", "PUT", "GET", "GET", "GET"]);
    expect(await effects(fixture)).toEqual({ usage: 1, deliveries: 1, counts: 1, published: 1, notices: 1, terminal_audits: 1 });
  });

  it("QA45 a rolled-back already-present settlement never permits reconciliation as a verified send", async () => {
    const fixture = await seed();
    const decision = await approved(fixture);
    const google = fixtureGoogle(fixture.reviewName, fixture.placeId);
    google.remote.reply = ANSWER;
    vi.stubGlobal("fetch", google.send);
    await owner.query(`CREATE FUNCTION fixture_review_failure_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture_review_commit_failed'; END; $$;
      CREATE CONSTRAINT TRIGGER fixture_review_failure_commit AFTER INSERT ON audit_events
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.event='delivery.publish_failed')
      EXECUTE FUNCTION fixture_review_failure_commit()`);
    let deliveryId: string;
    try {
      const response = await publish(decision);
      expect(response.status).toBe(200);
      const pending = await response.json();
      expect(pending).toMatchObject({ state: "publishing", counted: false });
      deliveryId = pending.deliveryId;
    } finally {
      await owner.query("DROP TRIGGER fixture_review_failure_commit ON audit_events; DROP FUNCTION fixture_review_failure_commit()");
    }
    expect(await persistedDelivery(deliveryId)).toMatchObject({ write_started_at: null, provider_receipt: null, verified_at: null });
    await owner.query("UPDATE deliveries SET created_at=now()-interval '61 seconds' WHERE id=$1", [deliveryId]);
    expect(await status(deliveryId)).toMatchObject({ state: "publishing", counted: false, reason: "review_binding_changed" });
    expect(google.methods).toEqual(["GET", "GET", "GET"]);
    expect(await effects(fixture)).toEqual({ usage: 0, deliveries: 1, counts: 0, published: 0, notices: 0, terminal_audits: 0 });
  });

  it.each([
    ["rate-limited write", 1, "failed", "provider_rate_limited"],
    ["revoked provider access", 0, "failed", "provider_forbidden"],
    ["edited source revision", 0, "failed", "review_binding_changed"],
    ["inconclusive write", 1, "publishing", undefined],
  ] as const)("QA46 distinguishes %s without counting or resending", async (scenario, writes, outcome, reason) => {
    const fixture = await seed();
    const decision = await approved(fixture);
    const google = fixtureGoogle(fixture.reviewName, fixture.placeId);
    if (scenario === "rate-limited write") google.remote.putOutcome = 429;
    if (scenario === "revoked provider access") google.reads.push(403);
    if (scenario === "edited source revision") google.remote.revision = "2026-12-25T09:01:00Z";
    if (scenario === "inconclusive write") google.remote.putOutcome = 500;
    vi.stubGlobal("fetch", google.send);
    const response = await publish(decision);
    expect(response.status).toBe(200);
    const receipt = await response.json();
    expect(receipt).toMatchObject({ state: outcome, counted: false, ...(reason && { reason }) });
    expect(google.methods.filter((method) => method === "PUT")).toHaveLength(writes);
    expect(await persistedDelivery(receipt.deliveryId)).toMatchObject({
      state: outcome, counted: false, failure_reason: reason ?? null, provider_receipt: null,
    });
    expect(await effects(fixture)).toMatchObject({ usage: 0, notices: 0, terminal_audits: 0 });
  });

  it.each(["expired", "replacement", "revoked operator", "production"] as const)(
    "QA46 %s refuses before provider I/O or mutation", async (scenario) => {
      const fixture = await seed();
      const decision = await approved(fixture);
      const google = fixtureGoogle(fixture.reviewName, fixture.placeId);
      vi.stubGlobal("fetch", google.send);
      let expected = { status: 409, error: "connection_expired" };
      if (scenario === "expired") {
        await runtime.query("UPDATE oauth_connections SET expires_at=now()-interval '1 minute' WHERE id=$1", [fixture.connectionId]);
      } else if (scenario === "replacement") {
        await runtime.query("UPDATE oauth_connections SET status='revoked' WHERE id=$1", [fixture.connectionId]);
        await insertConnection(fixture.scope.workspaceId);
        await expect(begin(decision)).rejects.toMatchObject({ code: "review_binding_changed" });
        expected = { status: 409, error: "review_binding_changed" };
      } else if (scenario === "revoked operator") {
        await runtime.query("UPDATE workspace_members SET accepted_at=NULL WHERE workspace_id=$1 AND user_id=$2", [fixture.scope.workspaceId, actorId]);
        await expect(begin(decision)).rejects.toMatchObject({ code: "review_binding_changed" });
        state.membership = null;
        expected = { status: 403, error: "forbidden" };
      } else {
        vi.stubEnv("VERCEL_ENV", "production");
        expect(replyPilotAvailable()).toBe(false);
        expect(replyPilotFetch(process.env, google.send)).toBeNull();
        expected = { status: 404, error: "not_enabled" };
      }
      const response = await publish(decision);
      expect(response.status).toBe(expected.status);
      expect(await response.json()).toEqual({ error: expected.error });
      expect(google.methods).toEqual([]);
      expect(await effects(fixture)).toMatchObject({ usage: 0, deliveries: 0, notices: 0 });
    },
  );

  it("QA46 read-back keeps a pending delivery pinned to the original connection", async () => {
    const fixture = await seed();
    const decision = await approved(fixture);
    const google = fixtureGoogle(fixture.reviewName, fixture.placeId);
    google.remote.putOutcome = "timeout";
    vi.stubGlobal("fetch", google.send);
    const response = await publish(decision);
    expect(response.status).toBe(200);
    const { deliveryId } = await response.json();
    await owner.query("UPDATE deliveries SET created_at=now()-interval '61 seconds' WHERE id=$1", [deliveryId]);
    await runtime.query("UPDATE oauth_connections SET status='revoked' WHERE id=$1", [fixture.connectionId]);
    await insertConnection(fixture.scope.workspaceId);

    const before = google.methods.length;
    expect(await status(deliveryId)).toMatchObject({ state: "publishing", counted: false, reason: "connection_expired" });
    expect(google.methods).toHaveLength(before);
    expect(google.methods.filter((method) => method === "PUT")).toHaveLength(1);
    expect(await persistedDelivery(deliveryId)).toMatchObject({
      state: "publishing", write_started_at: expect.any(String), provider_receipt: null, verified_at: null,
    });
    expect(await effects(fixture)).toMatchObject({ usage: 0, deliveries: 1, published: 0, notices: 0 });
  });
});
