import { describe, expect, it } from "vitest";

import { summariseAllowanceHealth, type UsageRow } from "./allowance-health";

const period = "2026-11";

function row(overrides: Partial<UsageRow> = {}): UsageRow {
  return { workspaceId: "11111111-1111-1111-1111-111111111111", tier: "lite", period, approvedDeliveries: 1, storedAllowance: 3, ...overrides };
}

describe("summariseAllowanceHealth", () => {
  it("is clear when every row matches the contract", () => {
    const health = summariseAllowanceHealth({ period, rows: [row(), row({ tier: "paid", storedAllowance: null, approvedDeliveries: 40 })] });
    expect(health).toMatchObject({ status: "clear", checked: 2, overAllowance: 0, allowanceDrift: 0 });
    expect(health.findings).toEqual([]);
  });

  it("flags a lite owner recorded past the three-delivery allowance", () => {
    const health = summariseAllowanceHealth({
      period,
      rows: [row({ approvedDeliveries: 4 }), row({ workspaceId: "22222222-2222-2222-2222-222222222222", approvedDeliveries: 9 })],
    });
    expect(health.status).toBe("attention");
    expect(health.overAllowance).toBe(2);
    expect(health.findings[0]).toContain("worst 22222222");
  });

  it("does not flag an unlimited tier for exceeding anything", () => {
    const health = summariseAllowanceHealth({ period, rows: [row({ tier: "paid", storedAllowance: null, approvedDeliveries: 500 })] });
    expect(health.overAllowance).toBe(0);
    expect(health.status).toBe("clear");
  });

  it("flags a stored allowance that no longer matches the plan", () => {
    const health = summariseAllowanceHealth({ period, rows: [row({ storedAllowance: 5 })] });
    expect(health.status).toBe("attention");
    expect(health.allowanceDrift).toBe(1);
    expect(health.findings[0]).toContain("stored 5 for lite");
  });

  it("flags a lite row that stored unlimited", () => {
    const health = summariseAllowanceHealth({ period, rows: [row({ storedAllowance: null })] });
    expect(health.allowanceDrift).toBe(1);
    expect(health.findings[0]).toContain("stored unlimited");
  });

  it("ignores usage rows from another period", () => {
    const health = summariseAllowanceHealth({
      period,
      rows: [row({ period: "2026-10", approvedDeliveries: 99, storedAllowance: 1 })],
    });
    expect(health).toMatchObject({ status: "clear", checked: 0 });
  });

  it("reports both drifts at once", () => {
    const health = summariseAllowanceHealth({ period, rows: [row({ approvedDeliveries: 5, storedAllowance: 5 })] });
    expect(health).toMatchObject({ status: "attention", overAllowance: 1, allowanceDrift: 1 });
    expect(health.findings).toHaveLength(2);
  });
});
