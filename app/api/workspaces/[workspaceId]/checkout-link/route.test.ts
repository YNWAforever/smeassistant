import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import type { BillingCheckout } from "@/lib/repositories/billing";

const state = vi.hoisted(() => ({
  load: vi.fn(), save: vi.fn(), customer: vi.fn(), search: vi.fn(), create: vi.fn(), list: vi.fn(), retrieve: vi.fn(), expire: vi.fn(), subscriptions: vi.fn(),
  workspace: { id: "11111111-1111-4111-8111-111111111111", slug: "fixture", market: "hk", tier: "lite", stripe_customer_id: null as string | null },
  intent: null as BillingCheckout | null,
  sessions: [] as Stripe.Checkout.Session[], counter: 0, locked: false,
  Busy: class BillingBusyError extends Error {},
}));
vi.mock("@/lib/owner/billing-authorization", () => ({ loadWorkspaceBillingContext: state.load }));
vi.mock("@/lib/repositories/billing", () => {
  const repository = {
    workspace: async () => state.workspace,
    saveCustomer: state.save,
    reserveCheckout: async (workspaceId: string, params: Stripe.Checkout.SessionCreateParams) => state.intent ??= { workspace_id: workspaceId, attempt_id: `attempt-${++state.counter}`, checkout_params: params, stripe_session_id: null },
    checkout: async () => state.intent,
    saveCheckout: async (_id: string, attempt: string, session: string) => {
      if (state.intent?.attempt_id !== attempt) throw new Error("attempt_conflict");
      state.intent.stripe_session_id = session;
    },
    clearReconciledCheckout: async (_id: string, attempt: string) => { if (state.intent?.attempt_id === attempt) state.intent = null; },
    withBillingLock: async (_id: string, run: (repo: unknown) => Promise<unknown>) => {
      if (state.locked) throw new state.Busy("billing_busy");
      state.locked = true;
      try { return await run(repository); } finally { state.locked = false; }
    },
  };
  return { billingRepository: () => repository, BillingBusyError: state.Busy };
});
vi.mock("@/lib/stripe", () => ({
  stripeConfigured: () => true, getWorkspacePriceId: () => "price_fixture",
  getStripeClient: () => ({
    customers: { create: state.customer, search: state.search },
    subscriptions: { list: state.subscriptions },
    checkout: { sessions: { create: state.create, list: state.list, retrieve: state.retrieve, expire: state.expire } },
  }),
}));
import { POST } from "./route";
const id = state.workspace.id;
const request = (body: unknown = { locale: "en" }) => POST(new Request("http://localhost", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ workspaceId: id }) });
function session(sessionId = "cs_1", overrides: Partial<Stripe.Checkout.Session> = {}): Stripe.Checkout.Session {
  return { id: sessionId, mode: "subscription", customer: "cus_fixture", status: "open", created: 1, metadata: { workspace_id: id }, url: `https://checkout.stripe.test/${sessionId}`, ...overrides } as Stripe.Checkout.Session;
}
beforeEach(() => {
  vi.resetAllMocks();
  state.workspace = { ...state.workspace, tier: "lite", stripe_customer_id: null };
  state.intent = null; state.sessions = []; state.counter = 0; state.locked = false;
  vi.stubEnv("APP_ORIGIN", "http://localhost");
  vi.stubEnv("COMMERCIAL_CONTRACT_APPROVED", "2026-09-baseline");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture"); vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("STRIPE_HK_TIER_PRICE_ID", "price_hk"); vi.stubEnv("STRIPE_TW_TIER_PRICE_ID", "price_tw");
  state.load.mockImplementation(async () => ({ access: { ok: true }, workspace: { ...state.workspace } }));
  state.search.mockResolvedValue({ data: [], has_more: false });
  state.customer.mockResolvedValue({ id: "cus_fixture" });
  state.save.mockImplementation(async (_workspaceId: string, customer: string) => { state.workspace.stripe_customer_id = customer; });
  state.subscriptions.mockResolvedValue({ data: [], has_more: false });
  state.list.mockImplementation(async () => ({ data: [...state.sessions], has_more: false }));
  state.retrieve.mockImplementation(async (sessionId: string) => state.sessions.find((item) => item.id === sessionId));
  state.expire.mockImplementation(async (sessionId: string) => { const item = state.sessions.find((row) => row.id === sessionId)!; item.status = "expired"; return item; });
  state.create.mockImplementation(async (params: Stripe.Checkout.SessionCreateParams) => {
    const item = session(`cs_${state.sessions.length + 1}`, { metadata: params.metadata as Stripe.Metadata, customer: params.customer, created: state.sessions.length + 1 });
    state.sessions.push(item); return item;
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("durable checkout", () => {
  it("reserves a durable key and persists the customer before session creation", async () => {
    expect((await request()).status).toBe(200);
    expect(state.customer).toHaveBeenCalledWith({ metadata: { workspace_id: id } }, expect.objectContaining({ idempotencyKey: `workspace-customer-${id}`, maxNetworkRetries: 0 }));
    expect(state.save.mock.invocationCallOrder[0]).toBeLessThan(state.create.mock.invocationCallOrder[0]);
    expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_fixture", metadata: { workspace_id: id, checkout_attempt_id: "attempt-1" }, subscription_data: { metadata: { workspace_id: id } } }), expect.objectContaining({ idempotencyKey: "checkout-attempt-1" }));
  });
  it("stops on persistence failure before creating a checkout", async () => {
    state.save.mockRejectedValue(new Error("database unavailable"));
    expect((await request()).status).toBe(500); expect(state.create).not.toHaveBeenCalled();
  });
  it("reuses an open session across a 30s bucket boundary and a locale change", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-20T00:00:29Z"));
    const first = await (await request()).json(); vi.setSystemTime(new Date("2026-11-20T00:01:31Z"));
    expect(await (await request({ locale: "zh-TW" })).json()).toEqual(first);
    expect(state.create).toHaveBeenCalledTimes(1); expect(state.customer).toHaveBeenCalledTimes(1);
    expect(state.intent?.checkout_params.success_url).toContain("/en/");
  });
  it("rejects an overlapping request while the first provider call is held, then reuses its session", async () => {
    let release!: () => void; let entered!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const normal = state.create.getMockImplementation()!;
    state.create.mockImplementationOnce(async (...args: unknown[]) => { entered(); await held; return normal(...args); });
    const first = request(); await started;
    const second = await request(); expect(second.status).toBe(409); expect(await second.json()).toEqual({ error: "billing_busy" });
    release(); expect((await first).status).toBe(200); expect((await request()).status).toBe(200);
    expect(state.create).toHaveBeenCalledTimes(1);
  });
  it("recovers a provider-created session after a lost response", async () => {
    const normal = state.create.getMockImplementation()!;
    state.create.mockImplementationOnce(async (...args: unknown[]) => { await normal(...args); throw new Error("response lost"); });
    expect((await request()).status).toBe(500);
    expect((await request()).status).toBe(200); expect(state.create).toHaveBeenCalledTimes(1);
    expect(state.intent?.stripe_session_id).toBe("cs_1");
  });
  it("uses the same idempotency parameters if a failed request has no visible session yet", async () => {
    state.create.mockRejectedValueOnce(new Error("timeout"));
    expect((await request()).status).toBe(500); expect((await request({ locale: "zh-TW" })).status).toBe(200);
    expect(state.create.mock.calls[1][0]).toEqual(state.create.mock.calls[0][0]);
    expect(state.create.mock.calls[1][1].idempotencyKey).toBe(state.create.mock.calls[0][1].idempotencyKey);
  });
  it("adopts a legacy open session and expires other open links without creating a subscription", async () => {
    state.workspace.stripe_customer_id = "cus_fixture";
    state.sessions = [session("cs_old"), session("cs_duplicate", { created: 2 })];
    expect(await (await request()).json()).toEqual({ url: "https://checkout.stripe.test/cs_old" });
    expect(state.expire).toHaveBeenCalledWith("cs_duplicate", {}, expect.any(Object));
    expect(state.create).not.toHaveBeenCalled(); expect(state.intent?.stripe_session_id).toBe("cs_old");
  });
  it.each(["expired", "complete"] as const)("permits a later subscription after a %s session and confirmed terminal subscriptions", async (status) => {
    expect((await request()).status).toBe(200); state.sessions[0].status = status; state.sessions[0].subscription = "sub_old";
    state.subscriptions.mockResolvedValue({ data: [{ id: "sub_old", customer: "cus_fixture", status: "canceled", metadata: { workspace_id: id } }], has_more: false });
    expect((await request()).status).toBe(200); expect(state.create).toHaveBeenCalledTimes(2);
    expect(state.create.mock.calls[1][1].idempotencyKey).toBe("checkout-attempt-2");
  });
  it.each([31 * 60_000, 2 * 3600_000])("reconciles an uncertain attempt after %i ms and refreshes Stripe's minimum expiry", async (elapsed) => {
    state.create.mockRejectedValueOnce(new Error("never created"));
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-20T00:00:00Z"));
    expect((await request()).status).toBe(500); vi.setSystemTime(new Date(Date.parse("2026-11-20T00:00:00Z") + elapsed));
    expect((await request()).status).toBe(200);
    expect(state.create.mock.calls[1][0].expires_at).toBe(Math.floor(Date.now() / 1000) + 3600);
    expect(state.create.mock.calls[1][1].idempotencyKey).toBe("checkout-attempt-2");
  });
  it("fails closed for an old unknown customer outcome, then recovers when metadata identifies the customer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-20T00:00:00Z"));
    state.customer.mockRejectedValueOnce(new Error("unknown customer outcome"));
    expect((await request()).status).toBe(500);
    vi.setSystemTime(new Date("2026-11-21T01:00:00Z"));
    const response = await request(); expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "billing_reconciliation_required" });
    expect(state.customer).toHaveBeenCalledTimes(1);
    state.search.mockResolvedValue({ data: [{ id: "cus_fixture", metadata: { workspace_id: id } }], has_more: false });
    expect((await request()).status).toBe(200); expect(state.customer).toHaveBeenCalledTimes(1);
  });
  it("does not mint a replacement if a duplicate legacy open link cannot be expired", async () => {
    state.workspace.stripe_customer_id = "cus_fixture";
    state.sessions = [session("cs_old"), session("cs_other", { created: 2 })];
    state.expire.mockRejectedValue(new Error("session completed concurrently"));
    expect((await request()).status).toBe(500); expect(state.create).not.toHaveBeenCalled();
  });
  it("rechecks paid status inside serialization after an earlier authorization snapshot", async () => {
    state.workspace.tier = "paid";
    state.load.mockResolvedValue({ access: { ok: true }, workspace: { ...state.workspace, tier: "lite" } });
    expect((await request()).status).toBe(409); expect(state.search).not.toHaveBeenCalled(); expect(state.create).not.toHaveBeenCalled();
  });
  it("recovers an existing customer by exact workspace metadata", async () => {
    state.search.mockResolvedValue({ data: [{ id: "cus_fixture", metadata: { workspace_id: id } }], has_more: false });
    expect((await request()).status).toBe(200); expect(state.customer).not.toHaveBeenCalled();
    expect(state.search.mock.calls[0][0].query).toBe(`metadata['workspace_id']:'${id}'`);
  });
  it.each(["active", "trialing"])("returns subscription_exists for a current %s subscription", async (status) => {
    state.subscriptions.mockResolvedValue({ data: [{ id: "sub_1", customer: "cus_fixture", status, metadata: { workspace_id: id } }], has_more: false });
    const response = await request();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "subscription_exists" });
    expect(state.create).not.toHaveBeenCalled();
  });
  it.each(["incomplete", "past_due", "paused", "unpaid"])("returns subscription_action_required for a current %s subscription", async (status) => {
    state.subscriptions.mockResolvedValue({ data: [{ id: "sub_1", customer: "cus_fixture", status, metadata: { workspace_id: id } }], has_more: false });
    const response = await request();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "subscription_action_required" });
    expect(state.create).not.toHaveBeenCalled();
  });
  it("does not create after legacy checkout completes between subscription and checkout inventory reads", async () => {
    state.workspace.stripe_customer_id = "cus_fixture";
    state.sessions = [session("cs_completed", { status: "complete", subscription: "sub_just_created" })];
    const response = await request(); expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "billing_busy" }); expect(state.create).not.toHaveBeenCalled();
  });
  it("does not rotate a stored session that completes after its subscription inventory was read", async () => {
    expect((await request()).status).toBe(200);
    const attempt = state.intent?.attempt_id;
    state.sessions[0].status = "complete"; state.sessions[0].subscription = "sub_just_created";
    state.list.mockResolvedValue({ data: [], has_more: false });
    expect((await request()).status).toBe(409);
    expect(state.create).toHaveBeenCalledTimes(1); expect(state.intent?.attempt_id).toBe(attempt);
  });
  it.each(["lite", "paid"])("expires all legacy open links when a nonterminal subscription exists (local tier %s)", async (tier) => {
    state.workspace.tier = tier;
    state.workspace.stripe_customer_id = "cus_fixture";
    state.sessions = [session("cs_old"), session("cs_other", { created: 2 })];
    state.subscriptions.mockResolvedValue({ data: [{ id: "sub_current", customer: "cus_fixture", status: "active", metadata: { workspace_id: id } }], has_more: false });
    expect((await request()).status).toBe(409);
    expect(state.expire).toHaveBeenCalledTimes(2); expect(state.create).not.toHaveBeenCalled();
    expect(state.sessions.every((item) => item.status === "expired")).toBe(true);
  });
  it("fails closed on incomplete provider inventory", async () => {
    state.list.mockResolvedValue({ data: [], has_more: true });
    expect((await request()).status).toBe(500); expect(state.create).not.toHaveBeenCalled();
  });
  it("does not offer checkout to a staff-paid workspace without a customer", async () => {
    state.workspace.tier = "paid";
    expect((await request()).status).toBe(409); expect(state.search).not.toHaveBeenCalled(); expect(state.customer).not.toHaveBeenCalled();
  });
  it.each([null, [], 1, true, "en"])("rejects non-object JSON %j before authorization", async (body) => {
    expect((await request(body)).status).toBe(400); expect(state.load).not.toHaveBeenCalled(); expect(state.customer).not.toHaveBeenCalled();
  });
  it("does not contact Stripe when ownership is denied", async () => {
    state.load.mockResolvedValue({ access: { ok: false, code: "forbidden", status: 403 }, workspace: null });
    expect((await request()).status).toBe(403); expect(state.customer).not.toHaveBeenCalled();
  });
  it("reports a billing storage outage as 503, not an authorization denial", async () => {
    state.load.mockResolvedValue({ access: { ok: true }, workspace: null, unavailable: true });
    const response = await request();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
    expect(state.customer).not.toHaveBeenCalled();
  });
  it("closes new checkout when the contract is unapproved", async () => {
    vi.stubEnv("COMMERCIAL_CONTRACT_APPROVED", "");
    expect((await request()).status).toBe(503); expect(state.customer).not.toHaveBeenCalled();
  });
});
