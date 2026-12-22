import { expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { workspaceReadRepository } from "./workspace-read";

const workspaceId = "11111111-1111-4111-8111-111111111111";

it("keeps internal pilot AI ledger events out of owner activity", async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  const repository = workspaceReadRepository({ query } as unknown as Pick<Pool, "query">);
  await repository.activity(workspaceId, 50);
  const [sql, values] = query.mock.calls[0] as [string, unknown[]];
  expect(sql).toContain("event <> ALL($3::text[])");
  expect(values[2]).toEqual(expect.arrayContaining(["pilot.ai_reserved", "pilot.ai_settled", "pilot.ai_hold"]));
});
