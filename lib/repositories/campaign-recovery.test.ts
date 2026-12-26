import type { Pool } from "pg";
import { expect, it, vi } from "vitest";
import { applicationRepository } from "./applications";
import { artifactRepository } from "./artifacts";

it.each(["superseded", "offer_changed", "offer_expired", "approved"])(
  "checks device eligibility independently of an existing receipt (%s)", async status => {
    const receipt = { kind: "existing", delivery_id: "delivery", version_id: "v1", counted: false, state: "exported" };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("AS campaign FROM output_versions")) {
        return { rows: [{ id: "v1", workspace_id: "ws", location_id: null, action_id: "task", campaign: true }] };
      }
      if (sql.includes("public.export_output_version")) return { rows: [{ value: receipt }] };
      if (sql.includes("public.offer_current_for_version")) {
        if (status.startsWith("offer_")) throw new Error(status);
        return { rows: [{ approval_state: status, counted: true }] };
      }
      return { rows: [{ id: "task" }] };
    });
    const client = { query, release: vi.fn() };
    const result = artifactRepository(client as unknown as Pool).exportOutputVersion("v1", "owner", "copy", "same-key");
    if (status === "approved") await expect(result).resolves.toEqual({ ...receipt, receipt_counted: true });
    else await expect(result).rejects.toThrow(status === "superseded" ? "not_approved" : status);
  },
);

it("locks the offer before correction and keeps a successor's open slot", async () => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes("SELECT DISTINCT v.id")) return { rows: [] };
    if (sql.includes("UPDATE actions") && !sql.includes("NOT EXISTS")) throw new Error("actions_open_dedupe_idx");
    return { rows: [{ id: "a" }] };
  });
  const client = { query, release: vi.fn() };
  const pool = { connect: async () => client } as unknown as Pool;
  expect(await applicationRepository(pool).retract("ws", "a", "owner", "2026-12-13T00:00:00Z")).toEqual({ retracted: 1 });
  const sql = query.mock.calls.map(([statement]) => statement);
  const offer = sql.findIndex(statement => statement.includes("FROM offers") && statement.includes("FOR UPDATE"));
  expect(offer).toBeGreaterThan(0);
  expect(offer).toBeLessThan(sql.findIndex(statement => /FROM actions WHERE .*FOR NO KEY UPDATE/.test(statement)));
  const reopen = sql.find(statement => statement.includes("UPDATE actions"));
  expect(reopen).toContain("dedupe_key");
  expect(reopen).toContain("NOT IN ('completed','dismissed','cancelled','expired')");
  expect(sql.at(-1)).toBe("COMMIT");
});
