import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { InstagramGraphError } from "../../lib/oauth/instagram-graph";
import { INSTAGRAM_INSIGHTS_SCOPES, withInstagramAccessToken } from "../../lib/publishing/instagram-connection";
import { pullInstagramInsights, type PullInstagramInsightsDeps } from "../../lib/publishing/instagram-insights-pull";
import { instagramConnectionRepository } from "../../lib/repositories/instagram-connection";
import {
  InstagramInsightsConnectionChangedError,
  instagramInsightsRepository,
  type InstagramInsightInsert,
} from "../../lib/repositories/instagram-insights";
import { encryptToken } from "../../lib/security/token-crypto";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

/**
 * Pre-launch audit findings 6 and 7, against the real repository and a real
 * PostgreSQL: window semantics for dated vs lifetime points, atomic batch
 * writes, connection-generation fencing of reads and writes, stale cleanup that
 * can fail and be retried without touching the replacement account, disconnect,
 * pre-0026 rows, and workspace isolation. Graph is the only mocked dependency.
 */
const NOW = Date.UTC(2026, 10, 18, 12, 0, 0);
const ACCOUNT_A = { id: "17841400000000001", username: "account.a" };
const ACCOUNT_B = { id: "17841400000000002", username: "account.b" };
const ACCOUNT_C = { id: "17841400000000003", username: "account.c" };

const ACCOUNT_POINTS = [
  { metric: "impressions", period: "day", endTime: "2026-11-17T08:00:00+0000", value: 120 },
  { metric: "impressions", period: "day", endTime: "2026-11-16T08:00:00+0000", value: 98 },
  { metric: "reach", period: "day", endTime: "2026-11-17T08:00:00+0000", value: 77 },
  { metric: "profile_views", period: "day", endTime: "2026-11-17T08:00:00+0000", value: null },
];
const MEDIA_POINTS = [
  { metric: "impressions", period: "lifetime", endTime: null, value: 300 },
  { metric: "reach", period: "lifetime", endTime: null, value: 210 },
  { metric: "likes", period: "lifetime", endTime: null, value: 14 },
  { metric: "comments", period: "lifetime", endTime: null, value: null },
  { metric: "shares", period: "lifetime", endTime: null, value: 3 },
  { metric: "saved", period: "lifetime", endTime: null, value: 4 },
];

describe.runIf(process.env.NEON_INTEGRATION === "1")("Neon Instagram insights windows and connection fencing", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await owner.query("CREATE ROLE insights_login LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");
    const url = new URL(fixture.databaseUrl);
    url.username = "insights_login";
    url.password = "fixture-only";
    runtime = new Pool({ connectionString: url.href, max: 5 });
    await applyMigrations(owner);
  });

  afterAll(async () => {
    await Promise.all([runtime?.end(), owner?.end()]);
    fixture?.stop();
  });

  const graph = (): PullInstagramInsightsDeps["graph"] => ({
    getAccountInsights: (async () => ACCOUNT_POINTS) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getAccountInsights"],
    getMediaInsights: (async () => MEDIA_POINTS) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getMediaInsights"],
    listRecentMedia: (async () => [{ id: "media-1", permalink: null, timestamp: null, caption: null }]) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["listRecentMedia"],
  });

  /** The real token helper over the real connection table; only Graph is faked. */
  const tokenHelper = (): PullInstagramInsightsDeps["withToken"] => ((workspaceId, fn, options) =>
    withInstagramAccessToken(workspaceId, fn, {
      ...options,
      now: () => NOW,
      refresh: async () => { throw new Error("The fixture credential does not require refresh"); },
      repository: instagramConnectionRepository(runtime),
    })) as PullInstagramInsightsDeps["withToken"];

  const repository = () => instagramInsightsRepository(runtime);

  async function workspace(): Promise<string> {
    return (await runtime.query("INSERT INTO workspaces(slug,market,tier) VALUES($1,'hk','lite') RETURNING id", [`ws-${randomUUID().slice(0, 8)}`])).rows[0].id as string;
  }

  async function connect(ws: string, account: { id: string; username: string }): Promise<string> {
    return instagramConnectionRepository(runtime).replaceConnection({
      workspaceId: ws,
      accountRef: JSON.stringify(account),
      accessTokenEncrypted: encryptToken(`token-${account.id}`),
      scopes: [...INSTAGRAM_INSIGHTS_SCOPES],
      expiresAt: "2027-06-01T00:00:00.000Z",
    });
  }

  function pull(
    ws: string,
    overrides: {
      repository?: PullInstagramInsightsDeps["repository"];
      withToken?: PullInstagramInsightsDeps["withToken"];
      graph?: PullInstagramInsightsDeps["graph"];
      now?: number;
    } = {},
  ) {
    return pullInstagramInsights({ workspaceId: ws }, {
      repository: overrides.repository ?? repository(),
      withToken: overrides.withToken ?? tokenHelper(),
      graph: overrides.graph ?? graph(),
      now: () => overrides.now ?? NOW,
    });
  }

  const rows = async (ws: string) =>
    (await owner.query(
      `SELECT connection_id, account_ref, scope, media_ref, metric, period_start, period_end,
              value::text AS value, unavailable_reason, observed_at
         FROM instagram_insights WHERE workspace_id=$1
        ORDER BY scope, metric, period_end DESC NULLS LAST`,
      [ws],
    )).rows as Array<Record<string, unknown>>;

  const count = async (ws: string) =>
    (await owner.query("SELECT count(*)::int AS n FROM instagram_insights WHERE workspace_id=$1", [ws])).rows[0].n as number;

  it("stores dated account points with their real 24-hour window, lifetime media points undated, and reads the latest window deterministically", async () => {
    const ws = await workspace();
    const connection = await connect(ws, ACCOUNT_A);

    const result = await pull(ws);
    expect(result).toEqual({
      ok: true,
      accountRef: ACCOUNT_A.id,
      inserted: 10,
      unavailable: 2,
      observedAt: new Date(NOW).toISOString(),
      mediaScanned: 1,
      mediaUnavailable: null,
    });

    const stored = await rows(ws);
    expect(stored).toHaveLength(10);
    expect(stored.every((row) => row.connection_id === connection)).toBe(true);
    expect(stored.every((row) => row.account_ref === ACCOUNT_A.id)).toBe(true);

    // Meta's end_time is the end of the 24-hour window it describes. The pull
    // writes several days in one transaction (identical observed_at), so the
    // latest window must be chosen by period_end, never by UUID order.
    const impressions = stored.filter((row) => row.scope === "account" && row.metric === "impressions");
    expect(impressions).toHaveLength(2);
    const windows = impressions.map((row) => [(row.period_start as Date).toISOString(), (row.period_end as Date).toISOString()]).sort();
    expect(windows).toEqual([
      ["2026-11-15T08:00:00.000Z", "2026-11-16T08:00:00.000Z"],
      ["2026-11-16T08:00:00.000Z", "2026-11-17T08:00:00.000Z"],
    ]);

    const lifetime = stored.filter((row) => row.scope === "media");
    expect(lifetime).toHaveLength(6);
    expect(lifetime.every((row) => row.period_start === null && row.period_end === null)).toBe(true);

    // No stored row breaks the migration's both-ends-or-neither invariant.
    expect(
      (await owner.query(
        `SELECT count(*)::int AS n FROM instagram_insights
          WHERE workspace_id=$1 AND ((period_start IS NULL) <> (period_end IS NULL))`,
        [ws],
      )).rows[0].n,
    ).toBe(0);

    const latest = await repository().listLatest(ws, { accountRef: ACCOUNT_A.id, connectionId: connection });
    const latestImpressions = latest.find((row) => row.metric === "impressions" && row.scope === "account");
    expect(new Date(latestImpressions!.periodEnd!).toISOString()).toBe("2026-11-17T08:00:00.000Z");
    expect(latestImpressions?.connectionId).toBe(connection);
  });

  it("a later unavailable pull supersedes an older measured day instead of leaving it on screen", async () => {
    const ws = await workspace();
    const connection = await connect(ws, ACCOUNT_A);
    expect((await pull(ws)).ok).toBe(true);
    const before = await repository().listLatest(ws, { accountRef: ACCOUNT_A.id, connectionId: connection });
    const measured = before.find((row) => row.scope === "account" && row.metric === "impressions");
    expect(measured).toMatchObject({ value: 120 });

    // The next pull cannot read the metric any more: it must be recorded as
    // unavailable at a newer observed_at and shown instead of the stale number.
    const second = await pull(ws, {
      now: NOW + 24 * 60 * 60 * 1000,
      graph: {
        getAccountInsights: (async () => {
          throw new InstagramGraphError("forbidden", 10);
        }) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getAccountInsights"],
        getMediaInsights: (async () => []) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getMediaInsights"],
        listRecentMedia: (async () => []) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["listRecentMedia"],
      },
    });
    expect(second).toMatchObject({ ok: true, unavailable: 3 });

    const after = await repository().listLatest(ws, { accountRef: ACCOUNT_A.id, connectionId: connection });
    const unavailable = after.find((row) => row.scope === "account" && row.metric === "impressions");
    expect(unavailable).toMatchObject({ value: null, unavailableReason: "missing_permission", periodEnd: null });
    expect(Date.parse(unavailable!.observedAt)).toBeGreaterThan(Date.parse(measured!.observedAt));
  });

  it("rolls a late failure back so a failed pull never leaves partial observations", async () => {
    const ws = await workspace();
    const connection = await connect(ws, ACCOUNT_A);
    const valid = (metric: string): InstagramInsightInsert => ({
      connectionId: connection,
      accountRef: ACCOUNT_A.id,
      scope: "account",
      mediaRef: null,
      metric,
      periodStart: "2026-11-16T08:00:00.000Z",
      periodEnd: "2026-11-17T08:00:00.000Z",
      value: 1,
      unavailableReason: null,
    });
    // The last row violates migration 0024's CHECK ((period_start IS NULL) = (period_end IS NULL)).
    const invalid: InstagramInsightInsert = { ...valid("shares"), periodStart: "2026-11-16T08:00:00.000Z", periodEnd: null };

    await expect(repository().insertMany(ws, [valid("impressions"), valid("reach"), invalid]))
      .rejects.toMatchObject({ code: "23514" });
    expect(await count(ws)).toBe(0);
  });

  it("refuses a pull whose generation was revoked or whose account no longer matches, writing nothing", async () => {
    const ws = await workspace();
    const connectionA = await connect(ws, ACCOUNT_A);

    // Reconnect to B without any cleanup: generation A is revoked, B active.
    const connectionB = await connect(ws, ACCOUNT_B);
    expect(connectionB).not.toBe(connectionA);

    // A pull that started under A (its token helper still names A's generation)
    // is refused by the repository's active-generation guard.
    const stale = await pull(ws, {
      withToken: (async (_workspaceId, fn) => fn("stale-token", ACCOUNT_A, { id: connectionA, accountRef: JSON.stringify(ACCOUNT_A) })) as PullInstagramInsightsDeps["withToken"],
    });
    expect(stale).toEqual({ ok: false, reason: "connection_changed" });
    expect(await count(ws)).toBe(0);

    // Even with the active generation, rows naming another account are refused.
    const mismatch = await repository()
      .insertMany(ws, [{
        connectionId: connectionB,
        accountRef: ACCOUNT_A.id,
        scope: "account",
        mediaRef: null,
        metric: "reach",
        periodStart: null,
        periodEnd: null,
        value: null,
        unavailableReason: "no_data",
      }])
      .catch((error: unknown) => error);
    expect(mismatch).toBeInstanceOf(InstagramInsightsConnectionChangedError);
    expect(await count(ws)).toBe(0);
  });

  it("hides a withdrawn generation even when cleanup fails, then deletes only stale rows and retries", async () => {
    const ws = await workspace();
    const other = await workspace();
    const connectionA = await connect(ws, ACCOUNT_A);
    const otherConnection = await connect(other, ACCOUNT_C);

    expect((await pull(ws)).ok).toBe(true);
    expect((await pull(other)).ok).toBe(true);
    const rowsA = await count(ws);
    const rowsOther = await count(other);
    expect(rowsA).toBeGreaterThan(0);
    expect(rowsOther).toBe(rowsA);

    // Read while A is active.
    expect(await repository().listLatest(ws, { accountRef: ACCOUNT_A.id, connectionId: connectionA })).not.toHaveLength(0);

    // Reconnect to B; simulate a failed cleanup by not deleting anything.
    const connectionB = await connect(ws, ACCOUNT_B);
    expect(await count(ws)).toBe(rowsA); // old rows still on disk

    // The read re-checks the active generation in its own SQL: A's rows are
    // invisible even though the caller still names A's generation, so a late
    // old-account pull/cleanup cannot leak A into B's Results page.
    expect(await repository().listLatest(ws, { accountRef: ACCOUNT_A.id, connectionId: connectionA })).toEqual([]);

    // B's own pull is stored and readable; cleanup deletes A's rows only.
    expect((await pull(ws)).ok).toBe(true);
    const rowsB = (await count(ws)) - rowsA;
    expect(rowsB).toBeGreaterThan(0);
    expect(await repository().deleteStale(ws)).toBe(rowsA);
    expect(await count(ws)).toBe(rowsB);
    expect(await repository().deleteStale(ws)).toBe(0); // retry is idempotent
    expect(await repository().listLatest(ws, { accountRef: ACCOUNT_B.id, connectionId: connectionB })).not.toHaveLength(0);

    // A failed cleanup is distinguishable from a zero-row cleanup and does not
    // un-fence reads; a retry then succeeds.
    const failing = {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes("DELETE FROM public.instagram_insights")) throw new Error("injected_cleanup_failure");
        return runtime.query(sql, (params ?? []) as never[]);
      },
      connect: runtime.connect.bind(runtime),
    } as unknown as Parameters<typeof instagramInsightsRepository>[0];
    await expect(instagramInsightsRepository(failing).deleteStale(ws)).rejects.toThrow("injected_cleanup_failure");

    // The other workspace was never touched by this workspace's cleanup.
    expect(await count(other)).toBe(rowsOther);
    expect(await repository().listLatest(other, { accountRef: ACCOUNT_C.id, connectionId: otherConnection })).not.toHaveLength(0);
  });

  it("disconnect removes revoked and pre-0026 rows, hides data before cleanup, and is retryable", async () => {
    const ws = await workspace();
    const connection = await connect(ws, ACCOUNT_A);
    expect((await pull(ws)).ok).toBe(true);
    const generationRows = await count(ws);

    // A row written before 0026 has no generation; readers must never show it
    // and stale cleanup must remove it.
    await owner.query(
      `INSERT INTO instagram_insights(workspace_id, account_ref, scope, metric, value, unavailable_reason)
       VALUES($1,$2,'account','reach',NULL,'no_data')`,
      [ws, ACCOUNT_A.id],
    );
    // The pre-0026 row is never returned by the generation-scoped read.
    const visible = await repository().listLatest(ws, { accountRef: ACCOUNT_A.id, connectionId: connection });
    expect(visible.every((row) => row.connectionId === connection)).toBe(true);
    expect(await count(ws)).toBe(generationRows + 1);

    expect(await instagramConnectionRepository(runtime).disconnect(ws)).toBe(true);
    expect(await instagramConnectionRepository(runtime).activeConnection(ws)).toBeNull();
    // Before cleanup runs, reads are already fenced by the correlated active
    // check: no active credential, no values.
    expect(await repository().listLatest(ws, { accountRef: ACCOUNT_A.id, connectionId: connection })).toEqual([]);

    expect(await repository().deleteStale(ws)).toBe(generationRows + 1);
    expect(await count(ws)).toBe(0);
    expect(await repository().deleteStale(ws)).toBe(0);
  });

  it("enforces the connection-generation foreign key", async () => {
    const ws = await workspace();
    await expect(
      owner.query(
        "INSERT INTO instagram_insights(workspace_id, connection_id, account_ref, scope, metric, value) VALUES($1,$2,'acct','account','reach',1)",
        [ws, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: "23503", constraint: "instagram_insights_connection_id_fkey" });
  });

  it("a Graph refusal is recorded as unavailable without breaking the window invariant", async () => {
    const ws = await workspace();
    await connect(ws, ACCOUNT_A);
    const result = await pull(ws, {
      graph: {
        getAccountInsights: (async () => {
          throw new InstagramGraphError("forbidden", 10);
        }) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getAccountInsights"],
        getMediaInsights: (async () => []) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getMediaInsights"],
        listRecentMedia: (async () => []) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["listRecentMedia"],
      },
    });
    expect(result).toMatchObject({ ok: true, unavailable: 3 });
    const stored = await rows(ws);
    expect(stored.every((row) => row.period_start === null && row.period_end === null)).toBe(true);
    expect(stored.every((row) => row.value === null && row.unavailable_reason === "missing_permission")).toBe(true);
  });
});
