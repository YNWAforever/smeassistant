import { deliveryAllowanceForTier, type WorkspaceTier } from "../commercial/allowance";

/**
 * P25.1: at 1,000 owners nobody can eyeball billing. `workspace_usage` records
 * the allowance captured when the period row was created and the count of
 * approved deliveries; comparing both against the current contract catches the
 * two drifts that would otherwise surface as a refund conversation: an owner
 * charged past the cap, and a row whose allowance no longer matches the plan.
 */

export type UsageRow = {
  workspaceId: string;
  tier: WorkspaceTier;
  period: string;
  approvedDeliveries: number;
  storedAllowance: number | null;
};

export type AllowanceHealth = {
  status: "clear" | "attention";
  checked: number;
  overAllowance: number;
  allowanceDrift: number;
  findings: string[];
};

const shortId = (id: string) => id.slice(0, 8);

export function summariseAllowanceHealth(input: { period: string; rows: UsageRow[] }): AllowanceHealth {
  const rows = input.rows.filter(row => row.period === input.period);
  const findings: string[] = [];

  const over = rows.filter(row => {
    const contract = deliveryAllowanceForTier(row.tier);
    return contract !== null && row.approvedDeliveries > contract;
  });
  const drifted = rows.filter(row => row.storedAllowance !== deliveryAllowanceForTier(row.tier));

  if (over.length > 0) {
    const worst = over.reduce((left, right) => (right.approvedDeliveries > left.approvedDeliveries ? right : left));
    findings.push(
      `${over.length} workspace${over.length === 1 ? "" : "s"} recorded more deliveries than the plan allows; worst ${shortId(worst.workspaceId)} on ${worst.tier} at ${worst.approvedDeliveries}`,
    );
  }
  if (drifted.length > 0) {
    const example = drifted[0]!;
    findings.push(
      `${drifted.length} usage row${drifted.length === 1 ? " has" : "s have"} an allowance that no longer matches the contract; ${shortId(example.workspaceId)} stored ${example.storedAllowance === null ? "unlimited" : example.storedAllowance} for ${example.tier}`,
    );
  }

  return {
    status: findings.length === 0 ? "clear" : "attention",
    checked: rows.length,
    overAllowance: over.length,
    allowanceDrift: drifted.length,
    findings,
  };
}
