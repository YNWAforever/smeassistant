import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Unit half of upstream's test/integration/stripe-webhook.integration.test.ts
 * (actual SQL proof lives in neon-integrations): signature handling plus the
 * checkout and lifecycle branches against the explicit billing repository.
 */
const { constructEvent, retrieveSubscription, listSubscriptions, listCheckouts, expireCheckout } = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  retrieveSubscription: vi.fn(),
  listSubscriptions: vi.fn(), listCheckouts: vi.fn(), expireCheckout: vi.fn(),
}));
vi.mock("@/lib/stripe", async (importOriginal) => {
  // isWellFormedStripeSignature is the real, pure regex check (unit-tested
  // directly in route.unconfigured.test.ts) -- only the parts that reach
  // Stripe or its API key are stubbed here.
  const actual = await importOriginal<typeof import("@/lib/stripe")>();
  return {
    ...actual,
    stripeConfigured: () => true,
    constructWebhookEvent: constructEvent,
    getStripeClient: () => ({
      webhooks: { constructEvent },
      subscriptions: { retrieve: retrieveSubscription, list: listSubscriptions },
      checkout: { sessions: { list: listCheckouts, expire: expireCheckout } },
    }),
  };
});

const db = vi.hoisted(() => ({
  workspaces: new Map<
    string,
    { id: string; tier: string; stripe_customer_id: string | null; stripe_subscription_id?: string | null }
  >(),
  tierEvents: [] as Array<Record<string, unknown>>,
  updates: [] as Array<{ id: string; tier: string }>,
}));

vi.mock("@/lib/repositories/billing", () => {
  const repository = {
    workspace: async (id: string) => db.workspaces.get(id) ?? null,
    tierEvents: async (id: string) => db.tierEvents.filter((row) => row.workspace_id === id).toReversed(),
    saveCustomer: async (id: string, customer: string) => { db.workspaces.get(id)!.stripe_customer_id = customer; },
    withBillingLock: async (_id: string, run: (repo: unknown) => Promise<unknown>) => run(repository),
    findWorkspace: async (id: string | null, customer: string | null) =>
      id
        ? (db.workspaces.get(id) ?? null)
        : ([...db.workspaces.values()].find(
            (row) => row.stripe_customer_id === customer,
          ) ?? null),
    applyTier: async (id: string, tier: string, stripeEventId: string, subscriptionId: string) => {
      const current = db.workspaces.get(id);
      if (current) current.stripe_subscription_id = subscriptionId;
      if (current?.tier === tier) return;
      if (!db.tierEvents.some((row) => row.stripe_event_id === stripeEventId))
        db.tierEvents.push({
          workspace_id: id,
          tier,
          source: "stripe_webhook",
          stripe_event_id: stripeEventId,
        });
      const row = db.workspaces.get(id);
      if (row) row.tier = tier;
      db.updates.push({ id, tier });
    },
  };
  return { billingRepository: () => repository };
});

import { POST } from "./route";

const WS = "11111111-1111-4111-8111-111111111111";

function checkoutCompletedEvent(
  id: string,
  workspaceId: string,
  customerId: string,
) {
  return {
    id,
    type: "checkout.session.completed",
    data: {
      object: {
        customer: customerId,
        subscription: `sub_${id}`,
        metadata: { workspace_id: workspaceId },
      },
    },
  };
}
function subscriptionEvent(
  id: string,
  type: string,
  customerId: string,
  status: string,
) {
  return {
    id,
    type,
    data: { object: { id: `sub_${id}`, customer: customerId, status } },
  };
}
function currentSubscription(
  id: string,
  customerId: string,
  status: string,
  workspaceId?: string,
) {
  return {
    id,
    customer: customerId,
    status,
    metadata: workspaceId ? { workspace_id: workspaceId } : {},
  };
}
function webhookRequest(signature = "sig") {
  return new Request("http://localhost/api/webhooks/stripe", {
    method: "POST",
    body: "{}",
    headers: { "stripe-signature": signature },
  });
}

beforeEach(() => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test_123");
  db.workspaces.clear();
  db.tierEvents = [];
  db.updates = [];
  constructEvent.mockReset();
  retrieveSubscription.mockReset();
  listSubscriptions.mockReset().mockImplementation(async () => ({ data: [await retrieveSubscription.mock.results.at(-1)?.value].filter(Boolean), has_more: false }));
  listCheckouts.mockReset().mockResolvedValue({ data: [], has_more: false });
  expireCheckout.mockReset().mockResolvedValue({ status: "expired" });
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/webhooks/stripe", () => {
  it("rejects a request with no signature header", async () => {
    const res = await POST(
      new Request("http://localhost/api/webhooks/stripe", {
        method: "POST",
        body: "{}",
      }),
    );
    expect(res.status).toBe(400);
    expect(constructEvent).not.toHaveBeenCalled();
  });

  it("rejects a request whose signature fails verification", async () => {
    constructEvent.mockImplementation(() => {
      throw new Error("signature mismatch");
    });
    const res = await POST(webhookRequest("bad"));
    expect(res.status).toBe(400);
    expect(constructEvent).toHaveBeenCalledWith("{}", "bad", "whsec_test_123");
    expect(db.updates).toEqual([]);
  });

  it("refuses to run without STRIPE_WEBHOOK_SECRET", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    expect((await POST(webhookRequest("t=1,v1=abc123"))).status).toBe(500);
  });

  it("sets tier to paid on checkout.session.completed only after confirming current subscription status", async () => {
    db.workspaces.set(WS, {
      id: WS,
      tier: "lite",
      stripe_customer_id: "cus_abc",
    });
    constructEvent.mockReturnValue(
      checkoutCompletedEvent("evt_1", WS, "cus_abc"),
    );
    retrieveSubscription.mockResolvedValue(
      currentSubscription("sub_evt_1", "cus_abc", "active", WS),
    );

    const res = await POST(webhookRequest());
    expect(res.status).toBe(200);
    expect(retrieveSubscription).toHaveBeenCalledWith("sub_evt_1", {}, expect.objectContaining({ maxNetworkRetries: 0 }));
    expect(db.workspaces.get(WS)?.tier).toBe("paid");
    expect(db.tierEvents).toEqual([
      {
        workspace_id: WS,
        tier: "paid",
        source: "stripe_webhook",
        stripe_event_id: "evt_1",
      },
    ]);
  });

  it("does not grant paid access when Checkout completes with an incomplete subscription", async () => {
    db.workspaces.set(WS, {
      id: WS,
      tier: "lite",
      stripe_customer_id: "cus_inc",
    });
    constructEvent.mockReturnValue(
      checkoutCompletedEvent("evt_inc", WS, "cus_inc"),
    );
    retrieveSubscription.mockResolvedValue(
      currentSubscription("sub_evt_inc", "cus_inc", "incomplete", WS),
    );

    expect((await POST(webhookRequest())).status).toBe(200);
    expect(db.workspaces.get(WS)?.tier).toBe("lite");
    expect(db.tierEvents).toHaveLength(0);
  });

  it("downgrades an unpaid subscription found by Stripe customer id", async () => {
    db.workspaces.set(WS, {
      id: WS,
      tier: "paid",
      stripe_customer_id: "cus_unpaid",
    });
    constructEvent.mockReturnValue(
      subscriptionEvent(
        "evt_unpaid",
        "customer.subscription.updated",
        "cus_unpaid",
        "active",
      ),
    );
    retrieveSubscription.mockResolvedValue(
      currentSubscription("sub_evt_unpaid", "cus_unpaid", "unpaid"),
    );

    expect((await POST(webhookRequest())).status).toBe(200);
    expect(db.workspaces.get(WS)?.tier).toBe("lite");
    expect(db.tierEvents.map((e) => e.tier)).toEqual(["lite"]);
  });

  it("keeps access during past_due without writing a redundant tier event", async () => {
    db.workspaces.set(WS, {
      id: WS,
      tier: "paid",
      stripe_customer_id: "cus_due",
    });
    constructEvent.mockReturnValue(
      subscriptionEvent(
        "evt_due",
        "customer.subscription.updated",
        "cus_due",
        "past_due",
      ),
    );
    retrieveSubscription.mockResolvedValue(
      currentSubscription("sub_evt_due", "cus_due", "past_due"),
    );

    expect((await POST(webhookRequest())).status).toBe(200);
    expect(db.workspaces.get(WS)?.tier).toBe("paid");
    expect(db.tierEvents).toHaveLength(0);
  });

  it("returns 500 for an unknown current subscription status instead of guessing entitlement", async () => {
    db.workspaces.set(WS, {
      id: WS,
      tier: "paid",
      stripe_customer_id: "cus_x",
    });
    constructEvent.mockReturnValue(
      subscriptionEvent(
        "evt_x",
        "customer.subscription.updated",
        "cus_x",
        "active",
      ),
    );
    retrieveSubscription.mockResolvedValue(
      currentSubscription("sub_evt_x", "cus_x", "future_status"),
    );

    expect((await POST(webhookRequest())).status).toBe(500);
    expect(db.workspaces.get(WS)?.tier).toBe("paid");
  });

  it("is idempotent -- a duplicate event id re-applies the tier but records one event", async () => {
    db.workspaces.set(WS, {
      id: WS,
      tier: "lite",
      stripe_customer_id: "cus_ghi",
    });
    constructEvent.mockReturnValue(
      checkoutCompletedEvent("evt_3", WS, "cus_ghi"),
    );
    retrieveSubscription.mockResolvedValue(
      currentSubscription("sub_evt_3", "cus_ghi", "active", WS),
    );

    expect((await POST(webhookRequest())).status).toBe(200);
    db.workspaces.get(WS)!.tier = "lite"; // simulate a first delivery that failed between the two writes
    expect((await POST(webhookRequest())).status).toBe(200);
    expect(db.tierEvents).toHaveLength(1);
    expect(db.workspaces.get(WS)?.tier).toBe("paid");
  });

  it("does not downgrade an authoritative active subscription when an older duplicate is canceled", async () => {
    db.workspaces.set(WS, { id: WS, tier: "paid", stripe_customer_id: "cus_abc", stripe_subscription_id: "sub_current" });
    constructEvent.mockReturnValue(subscriptionEvent("old", "customer.subscription.deleted", "cus_abc", "canceled"));
    retrieveSubscription.mockResolvedValue(currentSubscription("sub_old", "cus_abc", "canceled", WS));
    listSubscriptions.mockResolvedValue({ data: [currentSubscription("sub_old", "cus_abc", "canceled", WS), currentSubscription("sub_current", "cus_abc", "active", WS)], has_more: false });
    expect((await POST(webhookRequest())).status).toBe(200);
    expect(db.workspaces.get(WS)).toMatchObject({ tier: "paid", stripe_subscription_id: "sub_current" });
    expect(db.tierEvents).toHaveLength(0);
  });

  it("adopts another still-paid duplicate when the prior authoritative subscription ends", async () => {
    db.workspaces.set(WS, { id: WS, tier: "paid", stripe_customer_id: "cus_abc", stripe_subscription_id: "sub_old" });
    constructEvent.mockReturnValue(subscriptionEvent("old", "customer.subscription.deleted", "cus_abc", "canceled"));
    retrieveSubscription.mockResolvedValue(currentSubscription("sub_old", "cus_abc", "canceled", WS));
    listSubscriptions.mockResolvedValue({ data: [currentSubscription("sub_old", "cus_abc", "canceled", WS), currentSubscription("sub_other", "cus_abc", "active", WS)], has_more: false });
    expect((await POST(webhookRequest())).status).toBe(200);
    expect(db.workspaces.get(WS)).toMatchObject({ tier: "paid", stripe_subscription_id: "sub_other" });
  });

  it("preserves a staff grant when an unrelated inactive subscription event arrives", async () => {
    db.workspaces.set(WS, { id: WS, tier: "paid", stripe_customer_id: "cus_abc" });
    db.tierEvents.push({ workspace_id: WS, source: "staff_grant", tier: "paid" });
    constructEvent.mockReturnValue(subscriptionEvent("old", "customer.subscription.deleted", "cus_abc", "canceled"));
    retrieveSubscription.mockResolvedValue(currentSubscription("sub_old", "cus_abc", "canceled", WS));
    expect((await POST(webhookRequest())).status).toBe(200);
    expect(db.workspaces.get(WS)?.tier).toBe("paid"); expect(db.updates).toEqual([]);
  });

  it("fails closed if Stripe metadata names a workspace with a different mapped customer", async () => {
    db.workspaces.set(WS, { id: WS, tier: "lite", stripe_customer_id: "cus_correct" });
    constructEvent.mockReturnValue(checkoutCompletedEvent("wrong", WS, "cus_wrong"));
    retrieveSubscription.mockResolvedValue(currentSubscription("sub_wrong", "cus_wrong", "active", WS));
    expect((await POST(webhookRequest())).status).toBe(500); expect(db.updates).toEqual([]);
  });

  it("expires leftover open checkout links after confirming a payable subscription", async () => {
    db.workspaces.set(WS, { id: WS, tier: "lite", stripe_customer_id: "cus_abc" });
    constructEvent.mockReturnValue(checkoutCompletedEvent("new", WS, "cus_abc"));
    retrieveSubscription.mockResolvedValue(currentSubscription("sub_new", "cus_abc", "active", WS));
    listCheckouts.mockResolvedValue({ data: [{ id: "cs_old", mode: "subscription", status: "open", metadata: { workspace_id: WS } }], has_more: false });
    expect((await POST(webhookRequest())).status).toBe(200);
    expect(expireCheckout).toHaveBeenCalledWith("cs_old", {}, expect.any(Object));
    expect(db.workspaces.get(WS)).toMatchObject({ tier: "paid", stripe_subscription_id: "sub_new" });
  });

  it("keeps a paid entitlement when leftover checkout cleanup fails", async () => {
    db.workspaces.set(WS, { id: WS, tier: "lite", stripe_customer_id: "cus_abc" });
    constructEvent.mockReturnValue(checkoutCompletedEvent("cleanup", WS, "cus_abc"));
    retrieveSubscription.mockResolvedValue(currentSubscription("sub_cleanup", "cus_abc", "active", WS));
    listCheckouts.mockRejectedValue(new Error("stripe unavailable"));
    expect((await POST(webhookRequest())).status).toBe(200);
    expect(db.workspaces.get(WS)).toMatchObject({ tier: "paid", stripe_subscription_id: "sub_cleanup" });
  });

  it("accepts uppercase workspace metadata and stores the canonical entitlement", async () => {
    db.workspaces.set(WS, { id: WS, tier: "lite", stripe_customer_id: "cus_abc" });
    constructEvent.mockReturnValue(checkoutCompletedEvent("case", WS.toUpperCase(), "cus_abc"));
    retrieveSubscription.mockResolvedValue(currentSubscription("sub_case", "cus_abc", "active", WS.toUpperCase()));
    expect((await POST(webhookRequest())).status).toBe(200);
    expect(db.workspaces.get(WS)?.tier).toBe("paid");
  });

  it("reconciles every subscription page before applying a cancellation", async () => {
    db.workspaces.set(WS, { id: WS, tier: "paid", stripe_customer_id: "cus_abc" });
    constructEvent.mockReturnValue(subscriptionEvent("old", "customer.subscription.deleted", "cus_abc", "canceled"));
    retrieveSubscription.mockResolvedValue(currentSubscription("sub_old", "cus_abc", "canceled", WS));
    listSubscriptions.mockResolvedValueOnce({ data: [currentSubscription("sub_old", "cus_abc", "canceled", WS)], has_more: true })
      .mockResolvedValueOnce({ data: [currentSubscription("sub_current", "cus_abc", "active", WS)], has_more: false });
    expect((await POST(webhookRequest())).status).toBe(200);
    expect(listSubscriptions.mock.calls[1][0].starting_after).toBe("sub_old"); expect(db.workspaces.get(WS)?.tier).toBe("paid");
  });

  it("returns 500 (so Stripe retries) when the checkout references an unknown workspace", async () => {
    constructEvent.mockReturnValue(
      checkoutCompletedEvent("evt_5", WS, "cus_none"),
    );
    retrieveSubscription.mockResolvedValue(
      currentSubscription("sub_evt_5", "cus_none", "active", WS),
    );
    expect((await POST(webhookRequest())).status).toBe(500);
  });
});
