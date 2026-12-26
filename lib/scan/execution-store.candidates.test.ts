import { describe, expect, it, vi } from "vitest";
import { buildTrendDiffDeps } from "./execution-store";

describe("QA34 owned comparison candidates", () => {
  it("verifies workspace, location, place, status and order before the candidate limit", async () => {
    const query = vi.fn(async (sql: string, values: unknown[]) => {
      void values;
      return { rows: sql.includes("WITH head AS")
        ? [{ id: "A-owner", status: "done", created_at: new Date("2026-12-21T00:00:00Z") }]
        : [] };
    });
    const candidates = await buildTrendDiffDeps({ query } as never, "C-owner").listCandidates("place");
    expect(candidates).toEqual([{ id: "A-owner", status: "done", created_at: "2026-12-21T00:00:00.000Z" }]);
    const candidateSql = String(query.mock.calls[0][0]);
    expect(query.mock.calls[0][1]).toEqual(["C-owner", "place"]);
    for (const guard of [
      "LEFT JOIN locations l ON l.id=j.location_id AND l.workspace_id=j.workspace_id",
      "j.location_id IS NOT NULL AND l.id IS NOT NULL",
      "c.workspace_id=h.workspace_id", "c.location_id=h.location_id",
      "btrim(c.place_id)=h.place_id", "c.status IN ('done','partial')",
      "c.created_at<h.created_at", "c.id<>h.id",
      "ORDER BY c.created_at DESC,c.id DESC", "LIMIT 12",
    ]) expect(candidateSql.replace(/\s+/g, " ")).toContain(guard);
    expect(candidateSql.indexOf("c.workspace_id=h.workspace_id")).toBeLessThan(candidateSql.indexOf("LIMIT 12"));
    expect(candidateSql.indexOf("ORDER BY c.created_at DESC,c.id DESC")).toBeLessThan(candidateSql.indexOf("LIMIT 12"));
  });

  it("keeps anonymous candidates separate and ignores unverified owned scope", async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes("WITH head AS")
        ? [{ id: "A-anonymous", status: "partial", created_at: new Date("2026-12-20T00:00:00Z") }]
        : [],
    }));
    await buildTrendDiffDeps({ query } as never, "C-anonymous").listCandidates("place");
    const candidateSql = String(query.mock.calls[0][0]).replace(/\s+/g, " ");
    expect(candidateSql).toContain("j.workspace_id IS NULL AND j.location_id IS NULL");
    expect(candidateSql).toContain("(h.workspace_id IS NULL AND c.workspace_id IS NULL AND c.location_id IS NULL)");
    expect(candidateSql).toContain("ORDER BY c.created_at DESC,c.id DESC LIMIT 12");
  });
});
