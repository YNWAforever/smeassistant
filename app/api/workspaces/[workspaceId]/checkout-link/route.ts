import { NextResponse } from "next/server";
import {
  getStripeClient,
  getWorkspacePriceId,
  stripeConfigured,
} from "@/lib/stripe";
import { billingRepository, BillingBusyError } from "@/lib/repositories/billing";
import { readJsonObject } from "@/lib/http/json-object";
import { billingStripeOptions, currentCustomerSubscriptions, currentCustomerCheckouts, findWorkspaceStripeCustomer } from "@/lib/commercial/billing-subscriptions";
import { loadWorkspaceBillingContext } from "@/lib/owner/billing-authorization";
import { isWorkspacePaid } from "@/lib/workspace/entitlement";
import { billingAvailability } from "@/lib/commercial/availability";
import { canonicalWorkspaceId } from "@/lib/commercial/workspace-id";

const WORKSPACE_ID_RE = /^[0-9a-f-]{36}$/i;
const LOCALES = new Set(["en", "zh-HK", "zh-TW"]);
const ACTION_REQUIRED_SUBSCRIPTION_STATUSES = new Set(["incomplete", "unpaid", "paused", "past_due"]);

/**
 * The self-serve twin of app/api/staff/workspaces/[workspaceId]/checkout-link/route.ts.
 * Same Checkout Session shape (customer reuse, matching metadata keys) --
 * differs only in authorization (workspace ownership via
 * loadWorkspaceBillingContext, not requireStaff()) and price resolution (the
 * workspace's own market, via getWorkspacePriceId, not a single global env
 * var). success_url/cancel_url need a locale because this is a customer-
 * facing surface the staff route's English-only console never had to be.
 *
 * Ported from upstream's /api/owner/workspaces/[workspaceId]/checkout-link.
 * Authorization is owner-only via loadWorkspaceBillingContext (§3.9); the
 * success/cancel URLs land on the workspace's own billing page.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ workspaceId: string }> },
) {
 const requestedWorkspaceId = (await params).workspaceId;
 const workspaceId = canonicalWorkspaceId(requestedWorkspaceId);
 if (!WORKSPACE_ID_RE.test(requestedWorkspaceId) || !workspaceId) {
    return NextResponse.json(
      { error: "workspaceId is invalid" },
      { status: 400 },
    );
  }

  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid JSON object" }, { status: 400 });
  const locale =
    typeof body.locale === "string" && LOCALES.has(body.locale)
      ? body.locale
      : null;
  if (!locale) {
    return NextResponse.json({ error: "locale is invalid" }, { status: 400 });
  }

  const { access, workspace, unavailable } = await loadWorkspaceBillingContext(workspaceId);
  if (!access.ok)
    return NextResponse.json({ error: access.code }, { status: access.status });
  if (unavailable) return NextResponse.json({ error: "unavailable" }, { status: 503 });
  if (!workspace) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }
  if (!billingAvailability().open) {
    return NextResponse.json({ error: "billing_unavailable" }, { status: 503 });
  }
  const billingPath = `/${locale}/owner/${workspace.slug ?? access.membership.workspaceSlug}/settings/billing`;

  if (!stripeConfigured()) {
    return NextResponse.json(
      { error: "Stripe is not configured" },
      { status: 500 },
    );
  }
  const appOrigin = process.env.APP_ORIGIN?.trim();
  if (!appOrigin) {
    return NextResponse.json(
      { error: "APP_ORIGIN is not configured" },
      { status: 500 },
    );
  }

  if (isWorkspacePaid(workspace.tier) && !workspace.stripe_customer_id) {
    return NextResponse.json({ error: "already_paid" }, { status: 409 });
  }

  const market =
    workspace.market === "hk" || workspace.market === "tw"
      ? workspace.market
      : null;
  if (!market) {
    console.error("[owner/checkout-link] workspace has no valid market", {
      category: "checkout_link_market_missing",
    });
    return NextResponse.json({ error: "unavailable" }, { status: 500 });
  }
  const priceId = getWorkspacePriceId(market);
  if (!priceId) {
    return NextResponse.json(
      { error: `Stripe price for ${market} is not configured` },
      { status: 500 },
    );
  }

  try {
    const stripe = getStripeClient();
    const repository = billingRepository();
    const deadline = Date.now() + 20_000;
    // Reservation commits separately before any provider side effect. Exact
    // URLs/locale/price/expiry remain fixed across tabs and lost responses.
    for (let pass = 0; pass < 2; pass += 1) {
      const attempt = await repository.reserveCheckout(workspaceId, {
        mode: "subscription",
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${appOrigin}${billingPath}?checkout=success`,
        cancel_url: `${appOrigin}${billingPath}?checkout=cancelled`,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        metadata: { workspace_id: workspaceId },
        subscription_data: { metadata: { workspace_id: workspaceId } },
      });
      const result = await repository.withBillingLock(workspaceId, async (locked) => {
        const current = await locked.workspace(workspaceId);
        if (!current) throw new Error("billing_workspace_missing");
        if (isWorkspacePaid(current.tier) && !current.stripe_customer_id) return NextResponse.json({ error: "already_paid" }, { status: 409 });
        const saved = await locked.checkout(workspaceId);
        if (!saved || saved.attempt_id !== attempt.attempt_id) throw new BillingBusyError("billing_busy");
        let customerId = current.stripe_customer_id;
        if (!customerId) {
          customerId = await findWorkspaceStripeCustomer(stripe, workspaceId, deadline, requestedWorkspaceId);
          if (!customerId) {
            // Search is eventually consistent. An ambiguous historical creation
            // past Stripe's key retention needs operator reconciliation.
            if ((saved.checkout_params.expires_at ?? 0) + 22 * 3600 <= Math.floor(Date.now() / 1000)) {
              return NextResponse.json({ error: "billing_reconciliation_required" }, { status: 409 });
            }
            const customer = await stripe.customers.create(
              { metadata: { workspace_id: workspaceId } },
              { ...billingStripeOptions(deadline), idempotencyKey: `workspace-customer-${workspaceId}` },
            );
            customerId = customer.id;
          }
          await locked.saveCustomer(workspaceId, customerId);
        }
        const subscriptions = await currentCustomerSubscriptions(stripe, customerId, workspaceId, deadline);
        const sessions = await currentCustomerCheckouts(stripe, customerId, workspaceId, deadline);
        const open = sessions.filter((session) => session.status === "open")
          .sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
        const terminalSubscriptionConfirmed = (value: typeof sessions[number]["subscription"]) => {
          const id = typeof value === "string" ? value : value?.id;
          return Boolean(id && subscriptions.some((subscription) => subscription.id === id && ["canceled", "incomplete_expired"].includes(subscription.status)));
        };
        const subscriptionExists = subscriptions.some((subscription) => !["canceled", "incomplete_expired"].includes(subscription.status));
        const activeSubscription = subscriptions.some((subscription) => subscription.status === "active" || subscription.status === "trialing");
        const actionRequiredSubscription = subscriptions.some((subscription) => ACTION_REQUIRED_SUBSCRIPTION_STATUSES.has(subscription.status));
        // Completion can race the subscription list. A completed session's OWN
        // subscription must be present and terminal before another is minted.
        const unverifiedCompletion = sessions.some((session) => session.status === "complete" && !terminalSubscriptionConfirmed(session.subscription));
        if (subscriptionExists || unverifiedCompletion || isWorkspacePaid(current.tier)) {
          for (const session of open) await stripe.checkout.sessions.expire(session.id, {}, billingStripeOptions(deadline));
          const error = isWorkspacePaid(current.tier)
            ? "already_paid"
            : activeSubscription
              ? "subscription_exists"
              : actionRequiredSubscription
                ? "subscription_action_required"
                : "billing_busy";
          return NextResponse.json({ error }, { status: 409 });
        }
        const canonical = open[0];
        if (canonical) {
          // Pre-migration links can coexist. Expire only extra open checkout
          // sessions; a completed charge/subscription always needs human review.
          for (const duplicate of open.slice(1)) {
            await stripe.checkout.sessions.expire(duplicate.id, {}, billingStripeOptions(deadline));
          }
          const fresh = await stripe.checkout.sessions.retrieve(canonical.id, {}, billingStripeOptions(deadline));
          if (fresh.status !== "open" || !fresh.url) return NextResponse.json({ error: "billing_busy" }, { status: 409 });
          if (saved.stripe_session_id && saved.stripe_session_id !== fresh.id) return { expiredAttempt: saved.attempt_id };
          await locked.saveCheckout(workspaceId, saved.attempt_id, fresh.id);
          return NextResponse.json({ url: fresh.url });
        }
        if (saved.stripe_session_id) {
          const session = await stripe.checkout.sessions.retrieve(saved.stripe_session_id, {}, billingStripeOptions(deadline));
          if (session.customer !== customerId) throw new Error("checkout_customer_conflict");
          if (session.status === "open") return NextResponse.json({ error: "billing_busy" }, { status: 409 });
          // All subscriptions were reconciled above. A completed checkout whose
          // subscription is now terminal can safely start a later subscription.
          if (session.status === "complete" && !terminalSubscriptionConfirmed(session.subscription)) return NextResponse.json({ error: "billing_busy" }, { status: 409 });
          if (session.status === "expired" || session.status === "complete") return { expiredAttempt: saved.attempt_id };
          throw new Error("checkout_status_unknown");
        }
        if (sessions.some((session) => session.metadata?.checkout_attempt_id === saved.attempt_id && ["expired", "complete"].includes(session.status ?? ""))) return { expiredAttempt: saved.attempt_id };
        // Inventory recovers sessions after lost responses, even after the
        // idempotency retention window. Never create with an invalid (<30m)
        // persisted expiration; rotate only after complete provider inventory.
        if ((saved.checkout_params.expires_at ?? 0) <= Math.floor(Date.now() / 1000) + 1800) return { expiredAttempt: saved.attempt_id };
        const session = await stripe.checkout.sessions.create({
          ...saved.checkout_params,
          customer: customerId,
          metadata: { ...saved.checkout_params.metadata, checkout_attempt_id: saved.attempt_id },
        }, { ...billingStripeOptions(deadline), idempotencyKey: `checkout-${saved.attempt_id}` });
        if (!session.url) throw new Error("checkout_url_missing");
        await locked.saveCheckout(workspaceId, saved.attempt_id, session.id);
        return NextResponse.json({ url: session.url });
      });
      if (result instanceof Response) return result;
      // Only reconciled terminal/absent checkout state can rotate the intent.
      // CAS after lock release cannot delete another request's replacement.
      await repository.clearReconciledCheckout(workspaceId, result.expiredAttempt);
    }
    return NextResponse.json({ error: "billing_busy" }, { status: 409 });
  } catch (error) {
    if (error instanceof BillingBusyError) return NextResponse.json({ error: "billing_busy" }, { status: 409 });
    console.error("Owner checkout-link creation failed", { category: "checkout_failed" });
    return NextResponse.json({ error: "unavailable" }, { status: 500 });
  }
}
