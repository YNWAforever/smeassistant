import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InstagramGraphError } from "@/lib/oauth/instagram-graph";
import { InstagramInsightsConnectionChangedError } from "@/lib/repositories/instagram-insights";
import { InstagramConnectionError } from "./instagram-connection";
import { pullInstagramInsights, INSTAGRAM_INSIGHTS_OPERATION_BUDGET_MS, INSTAGRAM_INSIGHTS_RETENTION_DAYS, type PullInstagramInsightsDeps } from "./instagram-insights-pull";

const unexpectedFetch = vi.fn(async () => { throw new Error("Instagram pull tests require a Graph fixture"); });
beforeEach(() => {
  unexpectedFetch.mockClear();
  vi.stubGlobal("fetch", unexpectedFetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(unexpectedFetch).not.toHaveBeenCalled();
});

const WORKSPACE = "2f1c1f80-0000-4000-8000-000000000001";
const ACCOUNT = { id: "17841400000000000", username: "kinnso.demo" };
const CONNECTION = { id: "11111111-1111-4111-8111-111111111111", accountRef: JSON.stringify(ACCOUNT) };
const NOW = Date.UTC(2026, 10, 18, 12, 0, 0);

type InsertRow = {
  connectionId: string;
  accountRef: string;
  scope: string;
  mediaRef: string | null;
  metric: string;
  periodStart: string | null;
  periodEnd: string | null;
  value: number | null;
  unavailableReason: string | null;
};

type Point = { metric: string; period: string | null; endTime: string | null; value: number | null };
type Media = { id: string; permalink: string | null; timestamp: string | null; caption: string | null };

type Overrides = {
  accountInsights?: Point[];
  mediaInsights?: Point[];
  recentMedia?: Media[];
  accountThrows?: InstagramGraphError;
  mediaListThrows?: InstagramGraphError;
  token?: "ok" | "connection_missing" | "connection_expired";
  insert?: "ok" | "connection_changed" | "throw";
  retention?: "ok" | "throw";
};

function setup(overrides: Overrides = {}) {
  const inserted: InsertRow[][] = [];
  const deleteOlderThan = vi.fn(async () => {
    if (overrides.retention === "throw") throw new Error("prune failed");
    return 2;
  });
  const repository = {
    insertMany: vi.fn(async (_workspaceId: string, rows: InsertRow[]) => {
      if (overrides.insert === "connection_changed") throw new InstagramInsightsConnectionChangedError();
      if (overrides.insert === "throw") throw new Error("insert failed late");
      inserted.push(rows);
      return rows.length;
    }),
    deleteOlderThan,
  };
  const accountPoints = overrides.accountInsights ?? [
    { metric: "impressions", period: "day", endTime: "2026-11-17T08:00:00+0000", value: 120 },
    { metric: "impressions", period: "day", endTime: "2026-11-16T08:00:00+0000", value: 98 },
    { metric: "reach", period: "day", endTime: "2026-11-17T08:00:00+0000", value: 77 },
    { metric: "profile_views", period: "day", endTime: "2026-11-17T08:00:00+0000", value: null },
  ];
  const mediaPoints = overrides.mediaInsights ?? [
    { metric: "impressions", period: "lifetime", endTime: null, value: 300 },
    { metric: "reach", period: "lifetime", endTime: null, value: 210 },
    { metric: "likes", period: "lifetime", endTime: null, value: 14 },
    { metric: "comments", period: "lifetime", endTime: null, value: null },
    { metric: "shares", period: "lifetime", endTime: null, value: 3 },
    { metric: "saved", period: "lifetime", endTime: null, value: 4 },
  ];
  const recentMedia = overrides.recentMedia ?? [{ id: "media-1", permalink: null, timestamp: null, caption: null }];

  const deps: PullInstagramInsightsDeps = {
    repository,
    now: () => NOW,
    graph: {
      getAccountInsights: (async () => {
        if (overrides.accountThrows) throw overrides.accountThrows;
        return accountPoints;
      }) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getAccountInsights"],
      getMediaInsights: (async () => mediaPoints) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getMediaInsights"],
      listRecentMedia: (async () => {
        if (overrides.mediaListThrows) throw overrides.mediaListThrows;
        return recentMedia;
      }) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["listRecentMedia"],
    },
    withToken: (async (_workspaceId: string, fn: (token: string, account: typeof ACCOUNT, connection: typeof CONNECTION) => Promise<unknown>) => {
      if (overrides.token === "connection_missing") throw new InstagramConnectionError("connection_missing");
      if (overrides.token === "connection_expired") throw new InstagramConnectionError("connection_expired");
      return fn("token", ACCOUNT, CONNECTION);
    }) as unknown as PullInstagramInsightsDeps["withToken"],
  };
  return { deps, inserted, deleteOlderThan };
}

describe("pullInstagramInsights", () => {
  it("stores dated daily points with a 24-hour window and lifetime media points undated", async () => {
    const { deps, inserted } = setup();
    const result = await pullInstagramInsights({ workspaceId: WORKSPACE }, deps);

    expect(result).toEqual({
      ok: true,
      accountRef: ACCOUNT.id,
      inserted: 10,
      unavailable: 2,
      observedAt: "2026-11-18T12:00:00.000Z",
      mediaScanned: 1,
      mediaUnavailable: null,
    });
    const rows = inserted.flat();
    expect(rows).toHaveLength(10);

    // Every stored row is fenced to the connection generation and account.
    expect(rows.every((row) => row.connectionId === CONNECTION.id)).toBe(true);
    expect(rows.every((row) => row.accountRef === ACCOUNT.id)).toBe(true);

    // Meta's daily end_time is the end of the 24-hour window it describes.
    expect(rows).toContainEqual({
      connectionId: CONNECTION.id,
      accountRef: ACCOUNT.id,
      scope: "account",
      mediaRef: null,
      metric: "impressions",
      periodStart: "2026-11-16T08:00:00.000Z",
      periodEnd: "2026-11-17T08:00:00.000Z",
      value: 120,
      unavailableReason: null,
    });
    expect(rows).toContainEqual(expect.objectContaining({
      metric: "impressions",
      periodStart: "2026-11-15T08:00:00.000Z",
      periodEnd: "2026-11-16T08:00:00.000Z",
      value: 98,
    }));

    // A daily point with a null value still keeps its window; a metric Meta did
    // not return is unavailable with no window, never zero.
    expect(rows).toContainEqual(expect.objectContaining({
      metric: "profile_views",
      periodStart: "2026-11-16T08:00:00.000Z",
      periodEnd: "2026-11-17T08:00:00.000Z",
      value: null,
      unavailableReason: "no_data",
    }));

    // Lifetime values have no clock window: both ends stay NULL.
    expect(rows).toContainEqual({
      connectionId: CONNECTION.id,
      accountRef: ACCOUNT.id,
      scope: "media",
      mediaRef: "media-1",
      metric: "impressions",
      periodStart: null,
      periodEnd: null,
      value: 300,
      unavailableReason: null,
    });
    expect(rows).toContainEqual(expect.objectContaining({ metric: "comments", periodStart: null, periodEnd: null, value: null, unavailableReason: "no_data" }));

    // The persisted set always satisfies migration 0024's window check and
    // never stores a value without an explicit unavailable reason.
    for (const row of rows) {
      expect(row.periodStart === null).toBe(row.periodEnd === null);
      if (row.periodStart && row.periodEnd) expect(Date.parse(row.periodEnd)).toBeGreaterThan(Date.parse(row.periodStart));
      expect(row.value === null).toBe(row.unavailableReason !== null);
    }
  });

  it("stores a daily point without a usable end_time as provider_error instead of inventing a window", async () => {
    const { deps, inserted } = setup({
      accountInsights: [
        { metric: "impressions", period: "day", endTime: null, value: 50 },
        { metric: "reach", period: "day", endTime: "not-a-time", value: 5 },
      ],
    });
    await pullInstagramInsights({ workspaceId: WORKSPACE }, deps);

    const rows = inserted.flat().filter((row) => row.scope === "account");
    expect(rows).toHaveLength(3); // impressions provider_error + reach provider_error + profile_views no_data
    for (const row of rows) {
      expect(row.periodStart).toBeNull();
      expect(row.periodEnd).toBeNull();
    }
    expect(rows.find((row) => row.metric === "impressions")).toMatchObject({ value: null, unavailableReason: "provider_error" });
    expect(rows.find((row) => row.metric === "reach")).toMatchObject({ value: null, unavailableReason: "provider_error" });
  });

  it("returns the connection reason and writes nothing when the token helper refuses", async () => {
    const { deps, inserted } = setup({ token: "connection_missing" });
    await expect(pullInstagramInsights({ workspaceId: WORKSPACE }, deps)).resolves.toEqual({ ok: false, reason: "connection_missing" });
    expect(inserted).toHaveLength(0);

    const expired = setup({ token: "connection_expired" });
    await expect(pullInstagramInsights({ workspaceId: WORKSPACE }, expired.deps)).resolves.toEqual({ ok: false, reason: "connection_expired" });
  });

  it("refuses the pull when the connection generation was replaced before the batch committed", async () => {
    const { deps, inserted, deleteOlderThan } = setup({ insert: "connection_changed" });
    await expect(pullInstagramInsights({ workspaceId: WORKSPACE }, deps)).resolves.toEqual({ ok: false, reason: "connection_changed" });
    expect(inserted).toHaveLength(0);
    expect(deleteOlderThan).not.toHaveBeenCalled();
  });

  it("propagates a late storage failure and leaves the observations and retention untouched", async () => {
    const { deps, inserted, deleteOlderThan } = setup({ insert: "throw" });
    await expect(pullInstagramInsights({ workspaceId: WORKSPACE }, deps)).rejects.toThrow("insert failed late");
    expect(inserted).toHaveLength(0);
    expect(deleteOlderThan).not.toHaveBeenCalled();
  });

  it("records missing permission per metric instead of failing the pull", async () => {
    const { deps, inserted } = setup({
      accountThrows: new InstagramGraphError("forbidden", 10),
      mediaListThrows: new InstagramGraphError("forbidden", 10),
    });
    const result = await pullInstagramInsights({ workspaceId: WORKSPACE }, deps);

    expect(result).toMatchObject({ ok: true, mediaScanned: 0, mediaUnavailable: "missing_permission" });
    const rows = inserted.flat();
    expect(rows.filter((row) => row.scope === "account")).toHaveLength(3);
    expect(rows.filter((row) => row.scope === "account").every((row) => row.value === null && row.unavailableReason === "missing_permission")).toBe(true);
    expect(rows.filter((row) => row.scope === "account").every((row) => row.periodStart === null && row.periodEnd === null)).toBe(true);
  });

  it("prunes observations older than the decided 12 months after storing, without failing the pull", async () => {
    const { deps, deleteOlderThan } = setup();
    await expect(pullInstagramInsights({ workspaceId: WORKSPACE }, deps)).resolves.toMatchObject({ ok: true });
    expect(deleteOlderThan).toHaveBeenCalledWith(WORKSPACE, new Date(NOW - INSTAGRAM_INSIGHTS_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString());

    const failing = setup({ retention: "throw" });
    await expect(pullInstagramInsights({ workspaceId: WORKSPACE }, failing.deps)).resolves.toMatchObject({ ok: true });
  });
  it("shares one Graph deadline across sequential calls and records unavailable rows after it expires", async () => {
    const { deps, inserted } = setup();
    let clock = NOW;
    const timeouts: Array<number | undefined> = [];
    deps.now = () => clock;
    deps.graph = {
      ...deps.graph,
      getAccountInsights: (async (_token: string, _account: string, _input: unknown, options: { timeoutMs?: number }) => {
        timeouts.push(options.timeoutMs);
        clock += 15_000;
        return [{ metric: "impressions", period: "day", endTime: "2026-11-17T08:00:00+0000", value: 120 }];
      }) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getAccountInsights"],
      listRecentMedia: (async (_token: string, _account: string, options: { timeoutMs?: number }) => {
        timeouts.push(options.timeoutMs);
        clock += 30_000;
        return [{ id: "media-1", permalink: null, timestamp: null, caption: null }];
      }) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["listRecentMedia"],
      getMediaInsights: vi.fn() as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getMediaInsights"],
    };
    const result = await pullInstagramInsights({ workspaceId: WORKSPACE }, deps);
    expect(timeouts).toEqual([10_000, 10_000]);
    expect(deps.graph!.getMediaInsights).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, mediaScanned: 1, mediaUnavailable: null });
    const rows = inserted.flat();
    expect(rows.filter((row) => row.scope === "media")).toHaveLength(6);
    expect(rows.filter((row) => row.scope === "media").every((row) => row.value === null && row.unavailableReason === "provider_error")).toBe(true);
  });
  it("keeps one absolute deadline when the token helper retries a 401", async () => {
    const { deps } = setup();
    let clock = NOW;
    const timeouts: Array<number | undefined> = [];
    deps.now = () => clock;
    let attempts = 0;
    deps.withToken = (async (_workspaceId: string, fn: (token: string, account: typeof ACCOUNT, connection: typeof CONNECTION) => Promise<unknown>) => {
      try {
        return await fn("first-token", ACCOUNT, CONNECTION);
      } catch (error) {
        if (error instanceof InstagramGraphError && error.code === "unauthorized") return fn("second-token", ACCOUNT, CONNECTION);
        throw error;
      }
    }) as unknown as PullInstagramInsightsDeps["withToken"];
    deps.graph = {
      ...deps.graph,
      getAccountInsights: (async (_token: string, _account: string, _input: unknown, options: { timeoutMs?: number }) => {
        timeouts.push(options.timeoutMs);
        attempts += 1;
        if (attempts === 1) {
          clock += INSTAGRAM_INSIGHTS_OPERATION_BUDGET_MS - 10_000;
          throw new InstagramGraphError("unauthorized", 190);
        }
        clock += 10_000;
        return [];
      }) as unknown as NonNullable<PullInstagramInsightsDeps["graph"]>["getAccountInsights"],
    };
    const result = await pullInstagramInsights({ workspaceId: WORKSPACE }, deps);
    expect(timeouts).toEqual([10_000, 10_000]);
    expect(attempts).toBe(2);
    expect(result).toMatchObject({ ok: true, mediaUnavailable: "provider_error" });
  });

  it("lets an unauthorized error escape so the token helper can refresh or expire the row", async () => {
    const { deps, inserted } = setup({ accountThrows: new InstagramGraphError("unauthorized", 190) });
    await expect(pullInstagramInsights({ workspaceId: WORKSPACE }, deps)).rejects.toMatchObject({ code: "unauthorized" });
    expect(inserted).toHaveLength(0);
  });

  it("exposes the repository generation guard as a retryable pull refusal, not a crash", async () => {
    const base = setup();
    const repository = {
      insertMany: vi.fn(async () => {
        throw new InstagramInsightsConnectionChangedError();
      }),
    };
    const deps: PullInstagramInsightsDeps = { ...base.deps, repository };
    const result = await pullInstagramInsights({ workspaceId: WORKSPACE }, deps);
    expect(result).toEqual({ ok: false, reason: "connection_changed" });
    expect(repository.insertMany).toHaveBeenCalledWith(WORKSPACE, expect.arrayContaining([expect.objectContaining({ connectionId: CONNECTION.id })]));
  });
});
