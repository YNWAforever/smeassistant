import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../scripts/neon/migrations";
import { artifactRepository } from "../../lib/repositories/artifacts";
import type { Membership } from "../../lib/auth";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

const state = vi.hoisted(() => ({
  pool: null as Pool | null,
  membership: null as Membership | null,
  limit: vi.fn(),
}));

vi.mock("../../lib/db/client", () => ({
  getPool: () => {
    if (!state.pool) throw new Error("fixture_missing");
    return state.pool;
  },
}));
vi.mock("../../lib/auth", async (original) => ({
  ...(await original<typeof import("../../lib/auth")>()),
  authorizeWorkspaceRequest: async () => ({
    ok: true as const,
    user: { id: state.membership!.userId, email: "b05@example.test", verified: true },
    membership: state.membership,
  }),
}));
vi.mock("../../lib/security/rate-limit", async (original) => ({
  ...(await original<typeof import("../../lib/security/rate-limit")>()),
  enforceRateLimit: (...args: unknown[]) => state.limit(...args),
}));

describe.runIf(process.env.NEON_INTEGRATION === "1")("B05 scoped receipts on owned PostgreSQL", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;
  let actor: string;
  let workspace: string;
  let slug: string;
  let primary: string;
  let other: string;
  let actionId: string;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await applyMigrations(owner);
    await owner.query("CREATE ROLE b05_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");
    const url = new URL(fixture.databaseUrl);
    url.username = "b05_runtime";
    url.password = "fixture-only";
    runtime = new Pool({ connectionString: url.href, connectionTimeoutMillis: 10_000, statement_timeout: 25_000 });
    state.pool = runtime;
    actor = (await runtime.query("INSERT INTO app_users(email) VALUES('b05@example.test') RETURNING id")).rows[0].id as string;
  });

  afterAll(async () => {
    state.pool = null;
    await Promise.all([owner?.end(), runtime?.end()]);
    fixture?.stop();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    state.limit.mockResolvedValue({ allowed: true, retryAfterSeconds: 1 });
    slug = `b05-${randomUUID().slice(0, 12)}`;
    workspace = (await runtime.query(
      "INSERT INTO workspaces(business_name,market,slug,tier,timezone) VALUES('Fixture','hk',$1,'lite','Asia/Hong_Kong') RETURNING id",
      [slug],
    )).rows[0].id as string;
    const locations = (await runtime.query(
      "INSERT INTO locations(workspace_id,slug,name,is_primary) VALUES($1,'primary','Primary',true),($1,'other','Other',false) RETURNING id,slug",
      [workspace],
    )).rows;
    primary = locations.find((row) => row.slug === "primary")!.id as string;
    other = locations.find((row) => row.slug === "other")!.id as string;
    await runtime.query(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,'b05@example.test','owner',now())",
      [workspace, actor],
    );
    actionId = (await runtime.query(
      `INSERT INTO actions(workspace_id,location_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,provided_inputs)
       VALUES($1,$2,'review-response','{"en":"Reply to reviews","zh-HK":"Reply to reviews","zh-TW":"Reply to reviews"}','{}','{}','high',50,'[]',10,'Live',$3,'{}') RETURNING id`,
      [workspace, primary, randomUUID()],
    )).rows[0].id as string;
    state.membership = {
      workspaceId: workspace,
      workspaceSlug: slug,
      userId: actor,
      email: "b05@example.test",
      role: "owner",
      locationScope: null,
    };
  });

  async function approvedVersion(body: string) {
    const repository = artifactRepository(runtime);
    const version = await repository.createOutputVersion({
      actionId,
      actor: actor,
      authorType: "user",
      actionRunId: null,
      body,
      alt: null,
      meta: {},
      baseVersionId: null,
    });
    await repository.approveOutputVersion(version.version_id, actor, null);
    return version.version_id;
  }

  async function setUsage(used: number) {
    await runtime.query(
      `INSERT INTO workspace_usage(workspace_id,period,approved_deliveries,allowance)
       SELECT id,to_char(now() AT TIME ZONE timezone,'YYYY-MM'),$2,3 FROM workspaces WHERE id=$1
       ON CONFLICT (workspace_id,period) DO UPDATE SET approved_deliveries=EXCLUDED.approved_deliveries,allowance=3`,
      [workspace, used],
    );
  }

  async function postExport(versionId: string, mode: "copy" | "export", key: string) {
    const route = await import("../../app/api/versions/[versionId]/export/route");
    return route.POST(new Request(`https://fixture.test/api/versions/${versionId}/export`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sme-locale": "en" },
      body: JSON.stringify({ mode, idempotency_key: key }),
    }), { params: Promise.resolve({ versionId }) });
  }

  async function getExport(versionId: string, mode: "copy" | "export") {
    const route = await import("../../app/api/versions/[versionId]/export/route");
    return route.GET(new Request(`https://fixture.test/api/versions/${versionId}/export?mode=${mode}`, {
      headers: { "x-sme-expected-actor": actor, "x-sme-expected-workspace": workspace },
    }), { params: Promise.resolve({ versionId }) });
  }

  it("QA20 keeps 3/3 once across a committed reply, v2 draft, storage loss, replay and a fresh key", async () => {
    const first = await approvedVersion("Approved reply text");
    await setUsage(2);
    const key = randomUUID();
    const committed = await postExport(first, "copy", key);
    expect(committed.status).toBe(200);
    const receipt = await committed.json();
    expect(receipt).toMatchObject({
      versionId: first,
      mode: "copy",
      counted: true,
      receiptCounted: true,
      usage: { approved_deliveries: 3, allowance: 3 },
    });

    const repository = artifactRepository(runtime);
    const draft = await repository.createOutputVersion({
      actionId,
      actor: actor,
      authorType: "user",
      actionRunId: null,
      body: "Newer draft is not the delivered version",
      alt: null,
      meta: {},
      baseVersionId: first,
    });
    expect(draft.version_no).toBe(2);

    const recovered = await getExport(first, "copy");
    expect(recovered.status).toBe(200);
    expect(recovered.headers.get("cache-control")).toBe("no-store");
    expect(await recovered.json()).toEqual({
      versionId: first,
      mode: "copy",
      receipt: {
        deliveryId: receipt.deliveryId,
        counted: false,
        receiptCounted: true,
        usage: { period: expect.any(String), approved_deliveries: 3, allowance: 3 },
      },
    });

    const replay = await postExport(first, "copy", key);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      versionId: first,
      counted: false,
      receiptCounted: true,
      deliveryId: receipt.deliveryId,
      usage: { approved_deliveries: 3, allowance: 3 },
    });

    const freshKey = await postExport(first, "copy", randomUUID());
    expect(freshKey.status).toBe(200);
    expect(await freshKey.json()).toMatchObject({
      versionId: first,
      counted: false,
      receiptCounted: false,
      usage: { approved_deliveries: 3, allowance: 3 },
    });

    const recoveredAgain = await getExport(first, "copy");
    expect((await recoveredAgain.json()).receipt).toMatchObject({
      deliveryId: receipt.deliveryId,
      counted: false,
      receiptCounted: true,
      usage: { approved_deliveries: 3, allowance: 3 },
    });
    expect((await runtime.query("SELECT approved_deliveries FROM workspace_usage WHERE workspace_id=$1", [workspace])).rows[0].approved_deliveries).toBe(3);
    expect((await runtime.query(
      "SELECT count(*) FILTER (WHERE counted)::int AS counted, count(*)::int AS total FROM deliveries WHERE workspace_id=$1 AND version_id=$2",
      [workspace, first],
    )).rows[0]).toEqual({ counted: 1, total: 2 });
    const notices = (await runtime.query(
      "SELECT title,body,href FROM workspace_notifications WHERE workspace_id=$1 AND kind='delivery.exported'",
      [workspace],
    )).rows;
    expect(notices).toEqual([{
      title: expect.objectContaining({ en: "Confirmed text ready" }),
      body: expect.objectContaining({ en: "Used this month: 3 of 3." }),
      href: `/en/owner/${slug}/actions/${actionId}?version=${first}&location=primary`,
    }]);
  });

  it("QA23 serializes two tabs, keeps one count and refuses unapproved, stale and wrong-role exports", async () => {
    const first = await approvedVersion("Approved version for two tabs");
    await setUsage(0);
    const ownerMembership = state.membership!;
    const responses = await Promise.all([
      postExport(first, "export", randomUUID()),
      postExport(first, "export", randomUUID()),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const receipts = await Promise.all(responses.map((response) => response.json()));
    expect(receipts.map((receipt) => receipt.counted).sort()).toEqual([false, true]);
    expect(receipts.filter((receipt) => receipt.receiptCounted)).toHaveLength(1);
    expect((await runtime.query("SELECT approved_deliveries FROM workspace_usage WHERE workspace_id=$1", [workspace])).rows[0].approved_deliveries).toBe(1);
    expect((await runtime.query("SELECT count(*)::int AS n FROM deliveries WHERE workspace_id=$1 AND counted", [workspace])).rows[0].n).toBe(1);
    expect((await runtime.query("SELECT count(*)::int AS n FROM workspace_notifications WHERE workspace_id=$1 AND kind='delivery.exported'", [workspace])).rows[0].n).toBe(1);

    const recovered = await getExport(first, "export");
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).receipt).toMatchObject({ counted: false, receiptCounted: true, usage: { approved_deliveries: 1, allowance: 3 } });

    const repository = artifactRepository(runtime);
    const second = await repository.createOutputVersion({
      actionId,
      actor: actor,
      authorType: "user",
      actionRunId: null,
      body: "Unapproved second version",
      alt: null,
      meta: {},
      baseVersionId: first,
    });
    const unapproved = await postExport(second.version_id, "copy", randomUUID());
    expect(unapproved.status).toBe(409);
    expect(await unapproved.json()).toEqual({ error: "not_approved" });

    state.membership = { ...ownerMembership, role: "viewer" };
    expect((await postExport(first, "export", randomUUID())).status).toBe(403);
    expect((await getExport(first, "export")).status).toBe(403);
    state.membership = { ...ownerMembership, role: "manager", locationScope: [other] };
    expect((await postExport(first, "export", randomUUID())).status).toBe(403);
    expect((await getExport(first, "export")).status).toBe(403);
    expect((await runtime.query("SELECT approved_deliveries FROM workspace_usage WHERE workspace_id=$1", [workspace])).rows[0].approved_deliveries).toBe(1);

    state.membership = ownerMembership;
    await repository.approveOutputVersion(second.version_id, actor, null);
    const stale = await postExport(first, "export", randomUUID());
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "not_approved" });
    expect((await runtime.query("SELECT count(*)::int AS n FROM deliveries WHERE workspace_id=$1 AND version_id=$2", [workspace, second.version_id])).rows[0].n).toBe(0);
    expect((await runtime.query("SELECT approved_deliveries FROM workspace_usage WHERE workspace_id=$1", [workspace])).rows[0].approved_deliveries).toBe(1);
    expect((await runtime.query("SELECT count(*)::int AS n FROM deliveries WHERE workspace_id=$1 AND counted", [workspace])).rows[0].n).toBe(1);
  });
});
