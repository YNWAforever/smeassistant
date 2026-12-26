import { expect, it, vi } from "vitest";
import { measurementRepository } from "./measurements";
import { workspaceReadRepository } from "./workspace-read";
import { completionId } from "../workspace/completion-id";
import type { SnapshotRecord } from "../workspace/snapshots";
import type { MeasurementInsert } from "../workspace/measurements";

const row: MeasurementInsert = {
  workspace_id: "shop",
  action_id: "reply",
  before_snapshot_id: "base",
  after_snapshot_id: "head",
  metric_key: "gbp.response_rate_pct",
  before_value: 20,
  after_value: 60,
  delta: 40,
  fact_type: "Attributed",
  attribution_basis: "verified",
  window_days: 10,
};

it("QA11: distinguishes the window rule on reload without changing the completion identity", async () => {
  const head = { id: "head", jobId: "job-head", workspaceId: "shop", locationId: "branch" } as SnapshotRecord;
  const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: "saved" }] });
  expect(await measurementRepository({ query }).insert([row], head)).toBe(1);
  const values = query.mock.calls[0][1];
  expect(values[0]).toBe(completionId("measurement", row.action_id, head.id));
  expect(values[5]).not.toBe(row.metric_key);
  const stored = { ...row, metric_key: values[5] };
  query.mockResolvedValue({ rows: [stored] });
  const read = workspaceReadRepository({ query });
  expect(await read.measurements("shop")).toEqual([row]);
  expect(await read.measurements("shop")).toEqual([row]);
  expect(stored.metric_key).toBe(values[5]);
});

it("QA09–11: preserves the original meaning of historical attributions without reclassifying them", async () => {
  const history = [
    { ...row, metric_key: "gbp.days_since_last_review", attribution_basis: "exported" },
    { ...row, attribution_basis: "owner_asserted" },
    { ...row, attribution_basis: "verified" },
    { ...row, attribution_basis: null },
  ];
  const original = structuredClone(history);
  const query = vi.fn().mockResolvedValue({ rows: history });
  const result = await workspaceReadRepository({ query }).measurements("shop");
  expect(result.map((measurement) => measurement.attribution_basis)).toEqual([
    "exported", "legacy_owner_asserted", "legacy_verified", null,
  ]);
  expect(result.map((measurement) => measurement.metric_key)).toEqual(history.map((measurement) => measurement.metric_key));
  expect(result.every((measurement) => measurement.fact_type === "Attributed")).toBe(true);
  expect(history).toEqual(original);
});
