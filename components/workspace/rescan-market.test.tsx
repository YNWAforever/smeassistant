// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RescanButton } from "./rescan-button";
import { ProblemItem } from "./problem-item";

const mocks = vi.hoisted(() => ({ push: vi.fn(), rescan: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, refresh: vi.fn() }) }));
vi.mock("@/lib/workspace/client", () => ({ rescanLocation: mocks.rescan }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

for (const market of ["hk", "tw"] as const) {
  for (const entry of ["results", "problem"] as const) {
    it(`${entry} rescan retains stored ${market} market in an English interface`, async () => {
      mocks.rescan.mockResolvedValue({ ok: true, data: { jobId: "fixture-job" } });
      const props = { locale: "en" as const, market, workspaceId: "ws", workspaceSlug: "shop", tier: "paid" as const, role: "owner" as const, consentPolicyVersion: "fixture-policy" };
      if (entry === "results") render(<RescanButton {...props} locationId="loc" />);
      else render(<ProblemItem {...props} problem={{
        kind: "scan_failed", id: "job", reference: "SCAN-FIXTURE", correlationId: null, occurredAt: "2026-11-01T00:00:00Z",
        workspace: { id: "ws", slug: "shop", name: "Shop" }, locationId: "loc", actionId: null,
        businessName: "Shop", reason: "COLLECTION_FAILED", attempts: null, operatorAction: "none", ownerAction: "rescan", contactHref: null,
      }} />);
      fireEvent.click(screen.getByRole("button", { name: entry === "results" ? "Rescan" : "Scan again" }));
      fireEvent.click(screen.getByRole("button", { name: "I agree, rescan now" }));
      await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(`/en/scanning/fixture-job?market=${market}`));
      expect(mocks.rescan).toHaveBeenCalledWith("ws", "loc", { policyVersion: "fixture-policy", locale: "en" });
    });
  }
}
