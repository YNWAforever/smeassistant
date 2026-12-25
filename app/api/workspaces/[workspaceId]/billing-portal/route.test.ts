import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  load: vi.fn(),
  portal: vi.fn(),
}));
vi.mock("@/lib/owner/billing-authorization", () => ({
  loadWorkspaceBillingContext: state.load,
}));
vi.mock("@/lib/stripe", () => ({
  stripeConfigured: () => true,
  getStripeClient: () => ({
    billingPortal: { sessions: { create: state.portal } },
  }),
}));
import { POST } from "./route";
const id = "11111111-1111-4111-8111-111111111111";
const workspace = {
  id,
  slug: "fixture",
  market: "hk",
  tier: "lite",
  stripe_customer_id: "cus_fixture" as string | null,
};
const request = (body: unknown = { locale: "en" }) =>
  POST(
    new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ workspaceId: id }) },
  );
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_ORIGIN", "http://localhost");
  vi.stubEnv("COMMERCIAL_CONTRACT_APPROVED", "2026-09-baseline");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("STRIPE_HK_TIER_PRICE_ID", "price_hk");
  vi.stubEnv("STRIPE_TW_TIER_PRICE_ID", "price_tw");
  state.load.mockResolvedValue({
    access: { ok: true },
    workspace: { ...workspace },
  });
  state.portal.mockResolvedValue({
    url: "https://billing.stripe.test/fixture",
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("billing-portal", () => {
  it("creates a portal session for an existing Stripe customer when billing is open", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: "https://billing.stripe.test/fixture" });
    expect(state.portal).toHaveBeenCalledWith(
      {
        customer: "cus_fixture",
        return_url: `http://localhost/en/owner/fixture/settings/billing`,
      },
      expect.objectContaining({ timeout: expect.any(Number), maxNetworkRetries: 0 }),
    );
    expect(state.portal.mock.calls[0][1].timeout).toBeLessThanOrEqual(5_000);
  });

  it("returns 409 no_subscription when open but the workspace has no Stripe customer yet", async () => {
    state.load.mockResolvedValue({
      access: { ok: true },
      workspace: { ...workspace, stripe_customer_id: null },
    });
    const response = await request();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "no_subscription" });
    expect(state.portal).not.toHaveBeenCalled();
  });

  it("returns 503 when the portal provider call exceeds its deadline", async () => {
    state.portal.mockRejectedValue(new Error("billing_provider_deadline"));
    const response = await request();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });

  it.each(["COMMERCIAL_CONTRACT_APPROVED", "STRIPE_HK_TIER_PRICE_ID", "STRIPE_TW_TIER_PRICE_ID", "STRIPE_WEBHOOK_SECRET"])("keeps existing customer management available when %s closes new sales", async (setting) => {
    vi.stubEnv(setting, "");
    const response = await request();
    expect(response.status).toBe(200);
    expect(state.portal).toHaveBeenCalledTimes(1);
  });

  it.each([null, [], 1, true, "en"])("rejects non-object JSON %j before authorization", async (body) => {
    expect((await request(body)).status).toBe(400);
    expect(state.load).not.toHaveBeenCalled();
    expect(state.portal).not.toHaveBeenCalled();
  });

  it("still returns the auth error, not 503, when billing is closed and access is denied", async () => {
    vi.stubEnv("COMMERCIAL_CONTRACT_APPROVED", "");
    state.load.mockResolvedValue({
      access: { ok: false, code: "forbidden", status: 403 },
      workspace: null,
    });
    const response = await request();
    expect(response.status).toBe(403);
    expect(state.portal).not.toHaveBeenCalled();
  });

  it("reports a billing storage outage as 503, not an authorization denial", async () => {
    state.load.mockResolvedValue({ access: { ok: true }, workspace: null, unavailable: true });
    const response = await request();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
    expect(state.portal).not.toHaveBeenCalled();
  });
});
