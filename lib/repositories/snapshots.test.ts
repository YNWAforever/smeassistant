import { describe, expect, it, vi } from "vitest";
import { snapshotComparisonContext, snapshotRepository } from "./snapshots";

const scope = { workspaceId: "ws", locationId: "branch" };

describe("comparison read and repair guards", () => {
  it("verifies owned locations and scopes the authoritative baseline snapshot before returning context", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [{
        status: "done", place_id: "place", base_job_id: "base-job",
        base_snapshot_id: "base", linked_base_job_id: "base-job",
      }],
    });
    expect(await snapshotComparisonContext({ query }, { ...scope, jobId: "head", baseJobId: "base-job" })).toEqual({
      status: "done", placeId: "place", baseJobId: "base-job",
      baseSnapshotId: "base", linkedBaseJobId: "base-job",
    });
    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    const normalized = sql.replace(/\s+/g, " ");
    expect(values).toEqual(["head", "ws", "branch", "base-job"]);
    for (const guard of [
      "JOIN locations l ON l.id=h.location_id AND l.workspace_id=h.workspace_id",
      "JOIN scan_snapshots hs ON hs.job_id=h.id AND hs.workspace_id=h.workspace_id AND hs.location_id=h.location_id",
      "c.workspace_id=h.workspace_id AND c.location_id=h.location_id",
      "btrim(c.place_id)=btrim(h.place_id)",
      "c.status IN ('done','partial')", "c.created_at<h.created_at",
      "ORDER BY c.created_at DESC, c.id DESC LIMIT 1",
      "h.id=$1 AND h.workspace_id=$2 AND h.location_id=$3",
    ]) expect(normalized).toContain(guard);
  });

  it("does not return a context for a forged, foreign or null-place row", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    expect(await snapshotComparisonContext({ query }, { ...scope, jobId: "forged" })).toBeNull();
  });

  it("requires verified relationships and matching place on persisted comparison reads", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    expect(await snapshotRepository({ query }).diff("head")).toBeNull();
    const [sql] = query.mock.calls[0] as [string];
    const normalized = sql.replace(/\s+/g, " ");
    expect(normalized).toContain("JOIN locations l ON l.id=h.location_id AND l.workspace_id=h.workspace_id");
    expect(normalized).toContain("b.workspace_id=h.workspace_id");
    expect(normalized).toContain("b.location_id IS NOT DISTINCT FROM h.location_id");
    expect(normalized).toContain("btrim(b.place_id)=btrim(h.place_id)");
  });

  it("keeps observation evidence immutable on a guarded link upsert", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    await expect(snapshotRepository({ query }).save({
      job_id: "head", workspace_id: "ws", location_id: "branch", market: "hk",
      observed_at: "2026-12-20T01:00:00Z", scoring_version: "2026-08-16",
      overall_score: 62, coverage: 0.75, module_states: {}, metrics: {},
      website_checks: null, comparable_to: "base", diff_id: "diff",
    })).rejects.toThrow("snapshot_scope_mismatch");
    const [sql] = query.mock.calls[0] as [string];
    expect(sql).toContain("ON CONFLICT(job_id) DO UPDATE SET comparable_to=EXCLUDED.comparable_to,diff_id=EXCLUDED.diff_id");
    expect(sql).not.toContain("observed_at=EXCLUDED.observed_at");
    expect(sql).not.toContain("metrics=EXCLUDED.metrics");
    expect(sql).not.toContain("website_checks=EXCLUDED.website_checks");
    expect(sql).not.toContain("module_states=EXCLUDED.module_states");
  });
});
