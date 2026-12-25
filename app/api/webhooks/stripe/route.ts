import { NextResponse } from "next/server";
import {
  constructWebhookEvent,
  getStripeClient,
  isWellFormedStripeSignature,
  stripeConfigured,
} from "@/lib/stripe";
import { billingRepository } from "@/lib/repositories/billing";
import { billingStripeOptions, currentCustomerSubscriptions, currentCustomerCheckouts, selectEntitledSubscription } from "@/lib/commercial/billing-subscriptions";
import {
  workspaceTierForStripeSubscriptionStatus,
  type WorkspaceTier,
} from "@/lib/workspace/entitlement";
import { canonicalWorkspaceId } from "@/lib/commercial/workspace-id";

/**
 * Not staff-authenticated -- verified via Stripe's signature header instead,
 * the same shared-secret trust model the scheduler's bearer-secret cron
 * dispatcher already uses: a secret proves the caller, not a staff session.
 *
 * Checkout and subscription lifecycle events both re-read the current Stripe
 * Subscription before applying access. Stripe doesn't guarantee webhook
 * delivery order, and a completed Checkout Session can still point at a
 * subscription whose initial payment is incomplete; the current Subscription
 * object is the entitlement source of truth in both cases.
 *
 * Verification order: missing signature header -> 400; blank
 * STRIPE_WEBHOOK_SECRET with a malformed header -> 400, else 500 "not
 * configured"; a well-formed header that fails verification -> 400; only a
 * genuinely signed event reaches the `!stripeConfigured()` 500 and the event
 * handling below -- an unsigned or malformed probe is rejected before any
 * configuration check runs. This route never checks contract approval
 * (`billingAvailability()`): it is the only place entitlement is written,
 * and must keep applying Stripe's events even while checkout is closed.
 */

interface StripeWebhookEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

interface StripeSubscriptionSnapshot {
  id: string;
  customer: string | { id?: unknown };
  status: string;
  metadata?: Record<string, unknown>;
}

interface WorkspaceEntitlementRow {
  id: string;
  tier: string | null;
}

const SUBSCRIPTION_LIFECYCLE_EVENTS = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
]);

function workspaceIdFromMetadata(
  metadata: Record<string, unknown> | undefined,
): string | null {
  return typeof metadata?.workspace_id === "string"
    ? canonicalWorkspaceId(metadata.workspace_id)
    : null;
}

function workspaceIdFromEvent(event: StripeWebhookEvent): string | null {
  return workspaceIdFromMetadata(
    event.data.object.metadata as Record<string, unknown> | undefined,
  );
}

function customerIdFromSubscription(
  subscription: StripeSubscriptionSnapshot,
): string | null {
  if (typeof subscription.customer === "string") return subscription.customer;
  return typeof subscription.customer?.id === "string"
    ? subscription.customer.id
    : null;
}

function subscriptionObjectId(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { id?: unknown }).id === "string"
  ) {
    return (value as { id: string }).id;
  }
  return null;
}

function subscriptionIdFromLifecycleEvent(
  event: StripeWebhookEvent,
): string | null {
  return subscriptionObjectId(event.data.object.id);
}

function subscriptionIdFromCheckoutEvent(
  event: StripeWebhookEvent,
): string | null {
  return subscriptionObjectId(event.data.object.subscription);
}

async function findWorkspaceForSubscription(
  repository: ReturnType<typeof billingRepository>,
  subscription: StripeSubscriptionSnapshot,
): Promise<WorkspaceEntitlementRow | null> {
  return repository.findWorkspace(
    workspaceIdFromMetadata(subscription.metadata),
    customerIdFromSubscription(subscription),
  );
}

async function retrieveCurrentSubscription(
  stripe: ReturnType<typeof getStripeClient>,
  subscriptionId: string,
  deadline: number,
): Promise<StripeSubscriptionSnapshot> {
  return (await stripe.subscriptions.retrieve(
    subscriptionId, {}, billingStripeOptions(deadline),
  )) as unknown as StripeSubscriptionSnapshot;
}

function requiredTierForSubscription(
  subscription: StripeSubscriptionSnapshot,
): WorkspaceTier {
  const tier = workspaceTierForStripeSubscriptionStatus(subscription.status);
  if (!tier) throw new Error("Stripe subscription has an unsupported status");
  return tier;
}

async function reconcileSubscription(
  stripe: ReturnType<typeof getStripeClient>, repository: ReturnType<typeof billingRepository>,
  subscriptionId: string, eventId: string, expectedWorkspaceId: string | null,
) {
  const deadline = Date.now() + 20_000;
  const subscription = await retrieveCurrentSubscription(stripe, subscriptionId, deadline);
  requiredTierForSubscription(subscription);
  const workspace = await findWorkspaceForSubscription(repository, subscription);
  if (!workspace) {
    if (expectedWorkspaceId) throw new Error("checkout_workspace_unknown");
    return;
  }
  if (expectedWorkspaceId && workspace.id !== expectedWorkspaceId) throw new Error("checkout_workspace_mismatch");
  const cleanup = await repository.withBillingLock(workspace.id, async (locked) => {
    const current = await locked.workspace(workspace.id);
    if (!current) throw new Error("billing_workspace_missing");
    const customerId = customerIdFromSubscription(subscription);
    if (!customerId || (current.stripe_customer_id && current.stripe_customer_id !== customerId)) throw new Error("billing_customer_workspace_conflict");
    if (!current.stripe_customer_id) {
      if (workspaceIdFromMetadata(subscription.metadata) !== workspace.id) throw new Error("billing_customer_unmapped");
      await locked.saveCustomer(workspace.id, customerId);
    }
    // Reconcile the whole current customer under the same lock as checkout.
    // An old duplicate's cancellation cannot revoke a different paid contract.
    const subscriptions = await currentCustomerSubscriptions(stripe, customerId, workspace.id, deadline);
    const entitled = selectEntitledSubscription(subscriptions, current.stripe_subscription_id, workspace.id);
    const latest = (await locked.tierEvents(workspace.id, 1))[0];
    if (current.tier === "paid" && latest?.source === "staff_grant") return null;
    if (!entitled && current.stripe_subscription_id && !subscriptions.some((item) => item.id === current.stripe_subscription_id)) {
      throw new Error("authoritative_subscription_missing");
    }
    if (!entitled && !subscriptions.some((item) => item.id === subscription.id)) throw new Error("event_subscription_missing");
    await locked.applyTier(workspace.id, entitled ? "paid" : "lite", eventId,
      entitled?.id ?? current.stripe_subscription_id ?? subscription.id);
    return entitled ? { stripe, customerId, workspaceId: workspace.id, deadline } : null;
  });
  if (cleanup) {
    const task = cleanup;
    try {
      // Entitlement is already committed. Expiring residual checkout sessions
      // is best effort and must never turn a paid event into a retry loop.
      const cleanupDeadline = Date.now() + 10_000;
      const checkouts = await currentCustomerCheckouts(task.stripe, task.customerId, task.workspaceId, cleanupDeadline);
      for (const checkout of checkouts.filter((session) => session.status === "open")) {
        await task.stripe.checkout.sessions.expire(checkout.id, {}, billingStripeOptions(cleanupDeadline));
      }
    } catch {
      console.error("[billing] post-entitlement checkout cleanup deferred", { category: "billing_checkout_cleanup_failed", workspaceId: task.workspaceId });
    }
  }
}

export async function POST(req: Request) {
  const signature = req.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json(
      { error: "Missing stripe-signature header" },
      { status: 400 },
    );
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    if (!isWellFormedStripeSignature(signature)) {
      return NextResponse.json(
        { error: "Invalid signature" },
        { status: 400 },
      );
    }
    return NextResponse.json(
      { error: "STRIPE_WEBHOOK_SECRET is not configured" },
      { status: 500 },
    );
  }

  const rawBody = await req.text();
  let event: StripeWebhookEvent;
  try {
    event = constructWebhookEvent(
      rawBody,
      signature,
      webhookSecret,
    ) as StripeWebhookEvent;
  } catch (err) {
    console.error("Stripe webhook signature verification failed", err);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  if (!stripeConfigured()) {
    return NextResponse.json(
      { error: "Stripe is not configured" },
      { status: 500 },
    );
  }

  const stripe = getStripeClient();
  const repository = billingRepository();

  try {
    if (event.type === "checkout.session.completed") {
      const expectedWorkspaceId = workspaceIdFromEvent(event);
      if (expectedWorkspaceId) {
        const subscriptionId = subscriptionIdFromCheckoutEvent(event);
        if (!subscriptionId)
          throw new Error(
            "Stripe Checkout Session is missing its subscription id",
          );

        await reconcileSubscription(stripe, repository, subscriptionId, event.id, expectedWorkspaceId);
      }
    } else if (SUBSCRIPTION_LIFECYCLE_EVENTS.has(event.type)) {
      const subscriptionId = subscriptionIdFromLifecycleEvent(event);
      if (!subscriptionId)
        throw new Error("Stripe subscription event is missing its object id");

      await reconcileSubscription(stripe, repository, subscriptionId, event.id, null);
    }
  } catch (err) {
    // A non-2xx response tells Stripe to retry this delivery. Swallowing the
    // failure here would leave a half-applied entitlement permanently wrong:
    // Stripe never retries a 200, and a later duplicate delivery must be able
    // to re-run the idempotent tier update below.
    console.error("Failed to apply Stripe webhook event", err);
    return NextResponse.json({ error: "processing_failed" }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
