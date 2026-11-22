import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { billingRepository, BillingBusyError } from "@/lib/repositories/billing";

const state = vi.hoisted(() => ({
  pool: null as Pool | null, workspaceId: "", create: vi.fn(),
  sessions: [] as Stripe.Checkout.Session[],
}));
vi.mock("@/lib/db/client", () => ({ getPool: () => state.pool }));
vi.mock("@/lib/owner/billing-authorization", () => ({
  loadWorkspaceBillingContext: async () => ({ access: { ok: true }, workspace: await billingRepository(state.pool!).workspace(state.workspaceId) }),
}));
vi.mock("@/lib/stripe", () => ({
  stripeConfigured: () => true, getWorkspacePriceId: () => "price_fixture",
  getStripeClient: () => ({
    customers: { create: vi.fn(async () => { throw new Error("unexpected_customer_creation"); }), search: vi.fn(async () => { throw new Error("unexpected_customer_search"); }) },
    subscriptions: { list: vi.fn(async () => ({ data: [], has_more: false })) },
    checkout: { sessions: {
      create: state.create,
      list: vi.fn(async () => ({ data: state.sessions, has_more: false })),
      retrieve: vi.fn(async (id: string) => state.sessions.find((session) => session.id === id)),
      expire: vi.fn(async () => { throw new Error("unexpected_expiry"); }),
    } },
  }),
}));
import { POST } from "@/app/api/workspaces/[workspaceId]/checkout-link/route";
const request = (locale = "en") => POST(new Request("http://localhost", { method: "POST", body: JSON.stringify({ locale }) }), { params: Promise.resolve({ workspaceId: state.workspaceId }) });
const params: Stripe.Checkout.SessionCreateParams = { mode: "subscription", metadata: { fixture: "first" } };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe.runIf(process.env.NEON_INTEGRATION === "1")("durable billing against owned PostgreSQL", () => {
  let single: Pool, competitor: Pool;
  beforeAll(() => {
    // global-setup creates/owns the disposable database and supplies this URL.
    state.pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 2_000 });
    single = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 1_000 });
    competitor = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 1_000 });
  });
  beforeEach(async () => {
    state.sessions = []; state.create.mockReset();
    state.workspaceId = (await state.pool!.query("INSERT INTO workspaces(slug,market,stripe_customer_id) VALUES('billing-' || gen_random_uuid()::text,'hk','cus_fixture') RETURNING id")).rows[0].id;
    vi.stubEnv("APP_ORIGIN", "http://localhost"); vi.stubEnv("COMMERCIAL_CONTRACT_APPROVED", "2026-09-baseline");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture"); vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
    vi.stubEnv("STRIPE_HK_TIER_PRICE_ID", "price_hk"); vi.stubEnv("STRIPE_TW_TIER_PRICE_ID", "price_tw");
    state.create.mockImplementation(async (input: Stripe.Checkout.SessionCreateParams) => {
      const session = { id: `cs_${state.workspaceId}_${state.sessions.length + 1}`, mode: "subscription", customer: "cus_fixture", status: "open", created: 1, url: "https://checkout.stripe.test/fixture", metadata: input.metadata } as Stripe.Checkout.Session;
      state.sessions.push(session); return session;
    });
  });
  afterAll(async () => {
    vi.unstubAllEnvs(); vi.useRealTimers();
    await state.pool?.query("DELETE FROM workspaces WHERE slug LIKE 'billing-%'");
    await Promise.all([state.pool?.end(), single?.end(), competitor?.end()]);
  });

  it("two SQL reservations converge on one committed attempt and immutable parameters", async () => {
    const a = billingRepository(single), b = billingRepository(competitor);
    const attempts = await Promise.all([a.reserveCheckout(state.workspaceId, params), b.reserveCheckout(state.workspaceId, { mode: "subscription", metadata: { fixture: "second" } })]);
    expect(attempts[0].attempt_id).toBe(attempts[1].attempt_id);
    expect(attempts[0].checkout_params).toEqual(attempts[1].checkout_params);
    expect((await state.pool!.query("SELECT count(*)::int AS n FROM workspace_billing_checkouts WHERE workspace_id=$1", [state.workspaceId])).rows[0].n).toBe(1);
  });

  it("uses one connection, fails competing locks fast, and releases on failure without losing the precommitted intent", async () => {
    const a = billingRepository(single), b = billingRepository(competitor);
    const intent = await a.reserveCheckout(state.workspaceId, params);
    const held = deferred(), entered = deferred();
    const first = a.withBillingLock(state.workspaceId, async (locked) => {
      expect((await locked.workspace(state.workspaceId))?.id).toBe(state.workspaceId);
      await locked.saveCheckout(state.workspaceId, intent.attempt_id, "cs_rollback");
      entered.resolve(); await held.promise;
      throw new Error("fixture_provider_failure");
    });
    const failed = expect(first).rejects.toThrow("fixture_provider_failure");
    await entered.promise;
    try { await expect(b.withBillingLock(state.workspaceId, async () => true)).rejects.toBeInstanceOf(BillingBusyError); }
    finally { held.resolve(); }
    await failed;
    expect(await a.checkout(state.workspaceId)).toMatchObject({ attempt_id: intent.attempt_id, stripe_session_id: null });
    await b.withBillingLock(state.workspaceId, async (locked) => {
      await locked.saveCheckout(state.workspaceId, intent.attempt_id, "cs_committed");
      await locked.applyTier(state.workspaceId, "paid", "evt_billing_" + state.workspaceId, "sub_" + state.workspaceId);
    });
    expect(await a.workspace(state.workspaceId)).toMatchObject({ tier: "paid", stripe_subscription_id: "sub_" + state.workspaceId });
    expect((await a.checkout(state.workspaceId))?.stripe_session_id).toBe("cs_committed");
  });

  it("serializes real concurrent route calls and reuses the session after a time bucket boundary", async () => {
    const held = deferred(), entered = deferred();
    const normal = state.create.getMockImplementation()!;
    state.create.mockImplementationOnce(async (...args: unknown[]) => { entered.resolve(); await held.promise; return normal(...args); });
    const first = request(); await entered.promise;
    try { expect((await request("zh-TW")).status).toBe(409); } finally { held.resolve(); }
    expect((await first).status).toBe(200);
    const intent = await billingRepository(state.pool!).checkout(state.workspaceId);
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
    try {
      expect((await request("zh-TW")).status).toBe(200);
      expect(state.create).toHaveBeenCalledTimes(1);
      expect((await billingRepository(state.pool!).checkout(state.workspaceId))?.attempt_id).toBe(intent?.attempt_id);
      expect(intent?.checkout_params.success_url).toContain("/en/");
    } finally { vi.restoreAllMocks(); }
  });

  it("recovers a provider side effect after SQL rollback and response loss without another creation", async () => {
    const normal = state.create.getMockImplementation()!;
    state.create.mockImplementationOnce(async (...args: unknown[]) => { await normal(...args); throw new Error("response_lost"); });
    expect((await request()).status).toBe(500);
    const saved = await billingRepository(state.pool!).checkout(state.workspaceId);
    expect(saved?.stripe_session_id).toBeNull(); expect(state.sessions).toHaveLength(1);
    expect((await request()).status).toBe(200); expect(state.create).toHaveBeenCalledTimes(1);
    expect(await billingRepository(state.pool!).checkout(state.workspaceId)).toMatchObject({ attempt_id: saved?.attempt_id, stripe_session_id: `cs_${state.workspaceId}_1` });
  });

  it("does not delete a replacement attempt when an expired attempt's cleanup arrives late", async () => {
    const repository = billingRepository(state.pool!);
    const old = await repository.reserveCheckout(state.workspaceId, params);
    await repository.clearReconciledCheckout(state.workspaceId, old.attempt_id);
    const replacement = await repository.reserveCheckout(state.workspaceId, params);
    await repository.clearReconciledCheckout(state.workspaceId, old.attempt_id);
    expect((await repository.checkout(state.workspaceId))?.attempt_id).toBe(replacement.attempt_id);
  });
});
