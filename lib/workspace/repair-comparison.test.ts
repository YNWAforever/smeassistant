import { describe, expect, it, vi } from "vitest";
import { classifyComparison, type ScanDiffRow, type SnapshotRecord } from "./snapshots";
import type { SnapshotComparisonContext } from "@/lib/repositories/snapshots";
import { repairPendingComparisons } from "./repair-comparison";

const head: SnapshotRecord = {
  id: "head-snap", jobId: "head-job", workspaceId: "ws", locationId: "branch",
  market: "hk", observedAt: "2026-12-20T01:00:00Z", scoringVersion: "2026-08-16",
  overallScore: 62, coverage: 0.75, moduleStates: {} as SnapshotRecord["moduleStates"],
  metrics: {}, websiteChecks: null, comparableTo: "base-snap", diffId: "diff",
  createdAt: "2026-12-20T01:00:01Z",
};
const diff: ScanDiffRow = {
  id: "diff", base_job_id: "base-job", head_job_id: "head-job", comparable: true,
  incomparable_reason: null, composite_withheld_reason: null, intersection_modules: ["gbp"],
  composite_base: 60, composite_head: 62, composite_delta: 2, resolved_findings: [],
  regressed_findings: [], decayed_findings: [], lost_coverage: [], gained_coverage: [],
  created_at: "2026-12-20T01:01:00Z",
};
const context = (overrides: Partial<SnapshotComparisonContext> = {}): SnapshotComparisonContext => ({
  status: "done", placeId: "place", baseJobId: "base-job",
  baseSnapshotId: "base-snap", linkedBaseJobId: "base-job", ...overrides,
});

describe("QA35 comparison states", () => {
  it.each([
    ["first_scan", { head: { ...head, diffId: null }, diff: null, context: context({ baseJobId: null, baseSnapshotId: null }) }],
    ["no_place", { head, diff: null, context: context({ placeId: null, baseJobId: null, baseSnapshotId: null }) }],
    ["pending_base", { head, diff: null, context: context({ baseSnapshotId: null }) }],
    ["pending_base", { head: { ...head, diffId: null }, diff: null, context: context({ baseJobId: null, baseSnapshotId: null, pendingBase: true }) }],
    ["pending_diff", { head, diff: null, context: context() }],
    ["incompatible", { head, diff: { ...diff, comparable: false, incomparable_reason: "SCORING_VERSION_MISMATCH" }, context: context() }],
    ["failed", { head, diff: null, context: null }],
    ["failed", { head, diff: null, context: null, lookupFailed: true }],
    ["ready", { head, diff, context: context() }],
  ] as const)("reports %s", (kind, input) => {
    expect(classifyComparison(input).kind).toBe(kind);
  });

  it("never calls a scan first when its baseline is missing, incompatible or the diff lookup failed", () => {
    expect(classifyComparison({ head, diff: null, context: context({ baseSnapshotId: null }) })).toEqual({
      kind: "pending_base", reason: null,
    });
    expect(classifyComparison({
      head, context: context(),
      diff: { ...diff, comparable: false, incomparable_reason: "SCORING_VERSION_MISMATCH" },
    })).toEqual({ kind: "incompatible", reason: "SCORING_VERSION_MISMATCH" });
    expect(classifyComparison({ head, diff, context: null, lookupFailed: true })).toEqual({
      kind: "failed", reason: "lookup_failed",
    });
  });

  it("does not treat a comparable but unlinked diff as ready", () => {
    expect(classifyComparison({ head: { ...head, comparableTo: null, diffId: null }, diff, context: context() }))
      .toEqual({ kind: "pending_diff", reason: null });
    expect(classifyComparison({ head, diff, context: context({ baseSnapshotId: null }) }))
      .toEqual({ kind: "pending_base", reason: null });
    expect(classifyComparison({ head, diff, context: context({ baseJobId: "other-job" }) }))
      .toEqual({ kind: "failed", reason: "scope_mismatch" });
  });
});

describe("bounded repair discovery", () => {
  it("applies an explicit workspace and location scope and a bounded keyset cursor", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const result = await repairPendingComparisons({ query, connect: vi.fn() } as never, {
      limit: 5,
      cursor: { createdAt: "2026-12-20T00:00:00Z", jobId: "cursor-job" },
      scope: { workspaceId: "ws", allowedLocationIds: ["branch"] },
    });
    expect(result).toEqual({ results: [], nextCursor: null, hasMore: false });
    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    const normalized = sql.replace(/\s+/g, " ");
    expect(normalized).toContain("workspace_id=$1::uuid");
    expect(normalized).toContain("location_id=ANY($2::uuid[])");
    expect(normalized).toContain("(j.created_at,j.id)<($3::timestamptz,$4::uuid)");
    expect(normalized).toContain("ORDER BY j.created_at DESC,j.id DESC");
    expect(normalized).toContain("LIMIT $5");
    expect(normalized.indexOf("ORDER BY j.created_at DESC,j.id DESC")).toBeLessThan(normalized.indexOf("LIMIT $5"));
    expect(values).toEqual(["ws", ["branch"], "2026-12-20T00:00:00Z", "cursor-job", 6]);
  });
});
