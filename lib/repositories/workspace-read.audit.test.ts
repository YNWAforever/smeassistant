import { expect, it, vi } from "vitest";
import type { AuditEventRow } from "../workspace/queries-pages";
import { workspaceReadRepository } from "./workspace-read";

const row = (fields: Partial<AuditEventRow>): AuditEventRow => ({
  id: 1, workspace_id: "shop", location_id: "central", actor_type: "user", actor_id: "member",
  event: "run.failed", entity_type: "action_run", entity_id: "run", payload: null,
  created_at: "2026-12-14T00:00:00Z", ...fields,
});

it("excludes internal usage events before applying the owner activity limit", async () => {
  const failure = row({ id: 1 });
  const ledger = [
    row({ id: 4, event: "run.usage_reconciled", actor_id: "private-operator-id", payload: {
      attempt_id: "private-attempt", statement_sha256: "private-digest", source: "operator_export",
    } }),
    row({ id: 3, event: "run.usage_observed" }),
    row({ id: 2, event: "run.provider_reserved" }),
    failure,
  ];
  const query = vi.fn().mockImplementation(async (sql: string, [, limit, internal]: [string, number, string[]]) => ({
    rows: (sql.includes("event <> ALL($3::text[])") ? ledger.filter(event => !internal.includes(event.event)) : ledger)
      .slice(0, limit),
  }));
  const result = await workspaceReadRepository({ query }).activity("shop", 1);
  expect(result.map(event => event.event)).toEqual(["run.failed"]);
});

it("preserves regular owner activity rows", async () => {
  const delivery = row({ event: "delivery.exported", entity_type: "delivery", entity_id: "delivery", payload: {
    action_id: "task", version_id: "version", version_no: 2, mode: "export", locale: "en",
  } });
  const query = vi.fn().mockResolvedValue({ rows: [delivery] });
  expect(await workspaceReadRepository({ query }).activity("shop", 100)).toEqual([delivery]);
});

it("preserves the scoped task verification read", async () => {
  const receipt = row({ event: "action.verification_checked", entity_type: "action", entity_id: "task",
    actor_type: "scanner", actor_id: null, payload: {
      verification: { outcome: "not_yet", checkedAt: "2026-12-14T00:00:00Z",
        sourceUrl: "https://example.test/page?campaign=summer#offers" },
    },
  });
  const query = vi.fn().mockResolvedValue({ rows: [receipt] });
  const result = await workspaceReadRepository({ query }).activity("shop", 1, { actionId: "task", locationId: "central" });
  expect(result).toEqual([receipt]);
  expect(query.mock.calls[0][1]).toEqual(["shop", 1, "task", "central"]);
});
