import { isWorkspaceTier } from "../commercial/allowance";
import type { UsageRow } from "./allowance-health";

/** The period row carries the allowance captured when it was created. */
export const USAGE_QUERY = `
  select u.workspace_id, u.period, u.approved_deliveries, u.allowance as stored_allowance, w.tier
  from public.workspace_usage u
  join public.workspaces w on w.id = u.workspace_id
  where u.period = $1
  order by u.approved_deliveries desc
  limit 5000`;

export function parseUsageRow(row: {
  workspace_id: string;
  period: string;
  approved_deliveries: number;
  stored_allowance: number | null;
  tier: string;
}): UsageRow {
  if (!isWorkspaceTier(row.tier)) throw new Error(`unknown workspace tier on ${row.workspace_id}: ${row.tier}`);
  return {
    workspaceId: row.workspace_id,
    tier: row.tier,
    period: row.period,
    approvedDeliveries: Number(row.approved_deliveries),
    storedAllowance: row.stored_allowance === null ? null : Number(row.stored_allowance),
  };
}
