import { describe, expect, it, vi } from "vitest";

import {
  InstagramInsightsConnectionChangedError,
  instagramInsightsRepository,
  type InstagramInsightInsert,
} from "./instagram-insights";

const WORKSPACE = "2f1c1f80-0000-4000-8000-000000000001";
const CONNECTION = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = { id: "17841400000000000", username: "kinnso.demo" };
const CONNECTION_ACCOUNT_REF = JSON.stringify(ACCOUNT);

type FakeCall = { sql: string; params: unknown[] | undefined };

/**
 * Minimal pg stand-in that records the transaction statements. `connect()`
 * returns a client sharing the same statement log, so BEGIN/INSERT/COMMIT and
 * ROLLBACK are observable in order without a database.
 */
function fakePool(options: {
  activeGeneration?: boolean;
  connectionAccountRef?: string;
  failInsertAt?: number;
  listRows?: Array<Record<string, unknown>>;
  deleteRows?: number;
} = {}) {
  const calls: FakeCall[] = [];
  let inserts = 0;
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { command: sql, rows: [] };
    if (sql.includes("FOR SHARE")) {
      return {
        command: "SELECT",
        rows: options.activeGeneration === false
          ? []
          : [{ id: CONNECTION, account_ref: options.connectionAccountRef ?? CONNECTION_ACCOUNT_REF }],
      };
    }
    if (sql.includes("INSERT INTO public.instagram_insights")) {
      inserts += 1;
      if (options.failInsertAt !== undefined && inserts >= options.failInsertAt) {
        throw Object.assign(new Error("insert failed"), { code: "23514", constraint: "instagram_insights_period_check" });
      }
      return { command: "INSERT", rows: [] };
    }
    if (sql.includes("DISTINCT ON (scope, media_ref, metric)")) return { command: "SELECT", rows: options.listRows ?? [] };
    if (sql.includes("DELETE FROM public.instagram_insights")) {
      return { command: "DELETE", rows: Array.from({ length: options.deleteRows ?? 0 }, (_, index) => ({ id: `row-${index}` })) };
    }
    return { command: "SELECT", rows: [] };
  });
  const client = { query, release: vi.fn() };
  return {
    calls,
    query,
    connect: vi.fn(async () => client),
  } as unknown as Parameters<typeof instagramInsightsRepository>[0] & { calls: FakeCall[] };
}

const row = (overrides: Partial<InstagramInsightInsert> = {}): InstagramInsightInsert => ({
  connectionId: CONNECTION,
  accountRef: ACCOUNT.id,
  scope: "account",
  mediaRef: null,
  metric: "impressions",
  periodStart: "2026-11-16T08:00:00.000Z",
  periodEnd: "2026-11-17T08:00:00.000Z",
  value: 120,
  unavailableReason: null,
  ...overrides,
});

describe("instagramInsightsRepository.insertMany", () => {
  it("fences the whole batch to the still-active generation and account in one transaction", async () => {
    const pool = fakePool();
    await expect(instagramInsightsRepository(pool).insertMany(WORKSPACE, [row(), row({ scope: "media", mediaRef: "media-1", periodStart: null, periodEnd: null })])).resolves.toBe(2);

    expect(pool.calls.filter((call) => call.sql === "BEGIN")).toHaveLength(1);
    expect(pool.calls.filter((call) => call.sql === "COMMIT")).toHaveLength(1);
    expect(pool.calls.filter((call) => call.sql === "ROLLBACK")).toHaveLength(0);
    const [begin, workspaceLock, guard, firstInsert] = pool.calls;
    expect(begin.sql).toBe("BEGIN");
    expect(workspaceLock.sql).toMatch(/FROM public\.workspaces WHERE id = \$1 FOR KEY SHARE/);
    expect(workspaceLock.params).toEqual([WORKSPACE]);
    expect(guard.sql).toContain("FOR SHARE");
    expect(firstInsert.sql).toContain("INSERT INTO public.instagram_insights");
    expect(guard.sql).toContain("status = 'active'");
    expect(guard?.sql).toContain("account_ref");
    expect(guard?.params).toEqual([WORKSPACE, CONNECTION]);
    const inserts = pool.calls.filter((call) => call.sql.includes("INSERT INTO public.instagram_insights"));
    expect(inserts).toHaveLength(2);
    expect(inserts[0].params?.[1]).toBe(CONNECTION);
    expect(inserts[0].params?.[2]).toBe(ACCOUNT.id);
  });

  it("rolls the whole batch back when a later insert fails", async () => {
    const pool = fakePool({ failInsertAt: 2 });
    await expect(instagramInsightsRepository(pool).insertMany(WORKSPACE, [row(), row({ metric: "reach" }), row({ metric: "profile_views" })]))
      .rejects.toMatchObject({ code: "23514" });
    expect(pool.calls.filter((call) => call.sql === "ROLLBACK")).toHaveLength(1);
    expect(pool.calls.filter((call) => call.sql === "COMMIT")).toHaveLength(0);
    expect(pool.calls.filter((call) => call.sql.includes("INSERT INTO public.instagram_insights"))).toHaveLength(2);
  });

  it("refuses when the generation is no longer active and inserts nothing", async () => {
    const pool = fakePool({ activeGeneration: false });
    const error = await instagramInsightsRepository(pool).insertMany(WORKSPACE, [row({ value: null, unavailableReason: "no_data" })]).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(InstagramInsightsConnectionChangedError);
    expect((error as Error).name).toBe("InstagramInsightsConnectionChangedError");
    expect(pool.calls.filter((call) => call.sql.includes("INSERT INTO public.instagram_insights"))).toHaveLength(0);
    expect(pool.calls.filter((call) => call.sql === "ROLLBACK")).toHaveLength(1);
  });

  it("refuses an active generation whose stored account no longer matches the rows", async () => {
    const pool = fakePool({ connectionAccountRef: JSON.stringify({ id: "999", username: "other" }) });
    const error = await instagramInsightsRepository(pool).insertMany(WORKSPACE, [row()]).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(InstagramInsightsConnectionChangedError);
    expect(pool.calls.filter((call) => call.sql.includes("INSERT INTO public.instagram_insights"))).toHaveLength(0);
  });

  it("rejects mixed-generation or mixed-account batches before opening a transaction", async () => {
    const pool = fakePool();
    await expect(instagramInsightsRepository(pool).insertMany(WORKSPACE, [row(), row({ connectionId: "another" })]))
      .rejects.toThrow("mixed_connection_generations");
    await expect(instagramInsightsRepository(pool).insertMany(WORKSPACE, [row(), row({ accountRef: "other" })]))
      .rejects.toThrow("mixed_accounts");
    expect(pool.calls.filter((call) => call.sql === "BEGIN")).toHaveLength(0);
  });
});

describe("instagramInsightsRepository.listLatest", () => {
  it("scopes by workspace, account and generation, and re-checks the active generation in the same statement", async () => {
    const pool = fakePool({
      listRows: [{
        id: "row-1", workspace_id: WORKSPACE, connection_id: CONNECTION, account_ref: ACCOUNT.id,
        scope: "account", media_ref: null, metric: "impressions",
        period_start: "2026-11-16 08:00:00+00", period_end: "2026-11-17 08:00:00+00",
        value: "120", unavailable_reason: null, observed_at: "2026-11-18 12:00:00.123456+00",
      }],
    });
    const rows = await instagramInsightsRepository(pool).listLatest(WORKSPACE, { accountRef: ACCOUNT.id, connectionId: CONNECTION });
    const read = pool.calls.find((call) => call.sql.includes("DISTINCT ON (scope, media_ref, metric)"));
    expect(read?.sql).toContain("workspace_id = $1 AND connection_id = $2 AND account_ref = $3");
    expect(read?.sql).toContain("EXISTS (");
    expect(read?.sql).toContain("active.status = 'active'");
    // Newest observation first so a later unavailable pull supersedes an older
    // measured day; period_end only breaks ties inside one pull's batch.
    expect(read?.sql).toContain("ORDER BY scope, media_ref, metric, observed_at DESC, period_end DESC NULLS LAST, id DESC");
    expect(read?.params).toEqual([WORKSPACE, CONNECTION, ACCOUNT.id]);
    expect(rows).toEqual([{
      id: "row-1",
      workspaceId: WORKSPACE,
      connectionId: CONNECTION,
      accountRef: ACCOUNT.id,
      scope: "account",
      mediaRef: null,
      metric: "impressions",
      periodStart: "2026-11-16 08:00:00+00",
      periodEnd: "2026-11-17 08:00:00+00",
      value: 120,
      unavailableReason: null,
      observedAt: "2026-11-18 12:00:00.123456+00",
    }]);
  });
});

describe("instagramInsightsRepository cleanup", () => {
  it("deleteStale removes revoked-generation rows and pre-0026 rows, never the active generation's", async () => {
    const pool = fakePool({ deleteRows: 3 });
    await expect(instagramInsightsRepository(pool).deleteStale(WORKSPACE)).resolves.toBe(3);
    const stale = pool.calls.find((call) => call.sql.includes("DELETE FROM public.instagram_insights"));
    expect(stale?.sql).toContain("connection_id IS NULL");
    expect(stale?.sql).toContain("status <> 'active'");
    expect(stale?.sql).not.toContain("status = 'active'");
    expect(stale?.params).toEqual([WORKSPACE]);
  });

  it("deleteOlderThan passes the cutoff down", async () => {
    const pool = fakePool({ deleteRows: 2 });
    const cutoff = "2025-11-18T12:00:00.000Z";
    await expect(instagramInsightsRepository(pool).deleteOlderThan(WORKSPACE, cutoff)).resolves.toBe(2);
    const prune = pool.calls.find((call) => call.sql.includes("observed_at <"));
    expect(prune?.params).toEqual([WORKSPACE, cutoff]);
  });
});
