// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CampaignReliability } from "@/lib/repositories/campaign-reliability";
import OpsCampaignsPage, { metadata } from "./page";

const { getUser, query } = vi.hoisted(() => ({ getUser: vi.fn(), query: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getUser }));
vi.mock("@/lib/db/client", () => ({ getPool: () => ({ query }) }));

const metrics: CampaignReliability = {
  runs: 7,
  providerAttempts: 9,
  unconfirmedReservations: 1,
  correctionAttempts: 3,
  correctedRuns: 2,
  failedRuns: 4,
  outstandingUsageRuns: 3,
  p95LatencyMs: 1950,
  completeCostUsd: 0.003,
  partialCostUsd: 0.000001,
  runsWithoutCompleteCost: 4,
};

const operator = { id: "operator-1", email: "operator@example.test", verified: true };
const privateText = "Private campaign draft for owner@example.test";

async function render() {
  const view = await OpsCampaignsPage({ params: Promise.resolve({ locale: "zh-HK" }) });
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(view);
  return root;
}

beforeEach(() => {
  vi.stubEnv("OPERATOR_EMAILS", operator.email);
  getUser.mockResolvedValue(operator);
  query.mockResolvedValueOnce({ rows: [{ id: operator.id }] });
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("/ops/campaigns", () => {
  it.each([null, { ...operator, email: "owner@example.test" }, { ...operator, verified: false }])(
    "returns 404 before any database read for session %j",
    async (session) => {
      getUser.mockResolvedValue(session);
      await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
      expect(query).not.toHaveBeenCalled();
    },
  );

  it("returns 404 before reading metrics if the allowlisted email has no application user", async () => {
    query.mockReset().mockResolvedValueOnce({ rows: [] });
    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("returns 404 before reading metrics if the email belongs to multiple application users", async () => {
    query.mockReset().mockResolvedValueOnce({ rows: [{ id: operator.id }, { id: "other-operator" }] });
    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("renders only the aggregate metrics and links through operator navigation", async () => {
    query.mockResolvedValueOnce({ rows: [{ ...metrics, draft: privateText, workspaceId: "private-workspace" }] });
    const root = await render();

    expect(query).toHaveBeenCalledTimes(2);
    const labels = Array.from(root.querySelectorAll("dt"), (term) => [
      term.textContent,
      term.nextElementSibling?.textContent,
    ]);
    expect(Object.fromEntries(labels)).toEqual({
      Runs: "7",
      "Provider attempts": "9",
      "Unconfirmed reservations": "1",
      "Length correction attempts": "3",
      "Length matched": "2",
      "Failed runs": "4",
      "Runs with outstanding usage": "3",
      "p95 run latency": "1,950 ms",
      "Estimated cost (complete, USD)": "$0.003",
      "Estimated cost (partial, USD)": "$0.000001",
      "Runs without complete cost estimates": "4",
    });
    expect(root.querySelector("nav a[aria-current='page']")?.getAttribute("href")).toBe("/zh-HK/ops/campaigns");
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(root.innerHTML).not.toContain(privateText);
    expect(root.innerHTML).not.toContain("private-workspace");
    expect(root.innerHTML).not.toContain(operator.email);
  });

  it("shows an empty state for zero campaign runs", async () => {
    query.mockResolvedValueOnce({ rows: [{ ...metrics, runs: 0 }] });
    const root = await render();
    expect(root.querySelector('[role="status"]')?.textContent).toBe("No campaign runs yet.");
    expect(root.querySelector("dl")).toBeNull();
  });

  it("distinguishes unknown latency and cost from a recorded zero cost", async () => {
    query.mockResolvedValueOnce({
      rows: [{ ...metrics, p95LatencyMs: null, completeCostUsd: 0, partialCostUsd: null }],
    });
    const root = await render();
    const displayed = new Map(Array.from(root.querySelectorAll("dt"), (term) => [
      term.textContent, term.nextElementSibling?.textContent,
    ]));
    expect(displayed.get("p95 run latency")).toBe("—");
    expect(displayed.get("Estimated cost (complete, USD)")).toBe("$0.00");
    expect(displayed.get("Estimated cost (partial, USD)")).toBe("—");
  });

  it("reports query failures without rendering or logging the database error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    query.mockRejectedValueOnce(new Error(privateText));
    const root = await render();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe("Campaign metrics could not be loaded.");
    expect(root.querySelector("dl")).toBeNull();
    expect(root.innerHTML).not.toContain(privateText);
    expect(log).toHaveBeenCalledWith("[ops] campaign_metrics_unavailable");
  });
});
