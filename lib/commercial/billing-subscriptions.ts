import type Stripe from "stripe";
import { workspaceTierForStripeSubscriptionStatus } from "@/lib/workspace/entitlement";
import { canonicalWorkspaceId } from "./workspace-id";

/** One bounded provider budget per billing operation; no implicit SDK retries
 * while a database lock is held. An uncertain checkout keeps its durable key. */
export function billingStripeOptions(deadline: number): Stripe.RequestOptions {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("billing_provider_deadline");
  return { timeout: Math.min(5_000, remaining), maxNetworkRetries: 0 };
}

export async function currentCustomerSubscriptions(
  stripe: Stripe, customerId: string, workspaceId: string, deadline: number,
): Promise<Stripe.Subscription[]> {
  const canonicalWorkspace = canonicalWorkspaceId(workspaceId);
  if (!canonicalWorkspace) throw new Error("billing_workspace_invalid");
  const subscriptions: Stripe.Subscription[] = [];
  let after: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const result = await stripe.subscriptions.list({
      customer: customerId, status: "all", limit: 100, ...(after ? { starting_after: after } : {}),
    }, billingStripeOptions(deadline));
    for (const subscription of result.data) {
      const customer = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
      const metadataWorkspace = subscription.metadata.workspace_id;
      if (customer !== customerId || (metadataWorkspace && canonicalWorkspaceId(String(metadataWorkspace)) !== canonicalWorkspace)) {
        throw new Error("billing_customer_workspace_conflict");
      }
      if (!workspaceTierForStripeSubscriptionStatus(subscription.status)) throw new Error("billing_subscription_status_unknown");
      subscriptions.push(subscription);
    }
    if (!result.has_more) return subscriptions;
    const last = result.data.at(-1)?.id;
    if (!last || last === after) throw new Error("billing_subscription_page_invalid");
    after = last;
  }
  throw new Error("billing_subscription_reconciliation_required");
}

export async function findWorkspaceStripeCustomer(stripe: Stripe, workspaceId: string, deadline: number, requestedWorkspaceId?: string): Promise<string | null> {
  // UUID comes from the authorized workspace, never from an unescaped search
  // field. Search can lag: immediate retries still use the same customer key;
  // the caller refuses an old unknown attempt when that key may be pruned.
  const canonical = canonicalWorkspaceId(workspaceId);
  if (!canonical) throw new Error("billing_workspace_invalid");
  const customers: Stripe.Customer[] = [];
  const requested = typeof requestedWorkspaceId === "string" ? canonicalWorkspaceId(requestedWorkspaceId) : null;
  const candidates = [canonical, canonical.toUpperCase()];
  if (requested === canonical && requestedWorkspaceId && !candidates.includes(requestedWorkspaceId)) candidates.push(requestedWorkspaceId);
  for (const candidate of candidates) {
    const result = await stripe.customers.search({ query: `metadata['workspace_id']:'${candidate}'`, limit: 100 }, billingStripeOptions(deadline));
    if (result.has_more || result.data.length > 100) throw new Error("billing_duplicate_customers");
    for (const customer of result.data) {
      if (canonicalWorkspaceId(String(customer.metadata.workspace_id ?? "")) !== canonical) throw new Error("billing_customer_workspace_conflict");
      if (!customers.some((item) => item.id === customer.id)) customers.push(customer);
    }
  }
  if (customers.length > 1) throw new Error("billing_duplicate_customers");
  const customer = customers[0];
  return customer?.id ?? null;
}

export async function currentCustomerCheckouts(stripe: Stripe, customerId: string, workspaceId: string, deadline: number): Promise<Stripe.Checkout.Session[]> {
  const canonicalWorkspace = canonicalWorkspaceId(workspaceId);
  if (!canonicalWorkspace) throw new Error("billing_workspace_invalid");
  const sessions: Stripe.Checkout.Session[] = [];
  let after: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const result = await stripe.checkout.sessions.list({ customer: customerId, limit: 100, ...(after ? { starting_after: after } : {}) }, billingStripeOptions(deadline));
    for (const session of result.data) {
      if (session.mode !== "subscription") continue;
      const metadataWorkspace = session.metadata?.workspace_id;
      if (metadataWorkspace && canonicalWorkspaceId(String(metadataWorkspace)) !== canonicalWorkspace) throw new Error("billing_checkout_workspace_conflict");
      sessions.push(session);
    }
    if (!result.has_more) return sessions;
    const last = result.data.at(-1)?.id;
    if (!last || last === after) throw new Error("billing_checkout_page_invalid");
    after = last;
  }
  throw new Error("billing_checkout_reconciliation_required");
}

export function selectEntitledSubscription(subscriptions: Stripe.Subscription[], authoritativeId?: string | null, workspaceId?: string) {
  const entitled = subscriptions.filter((subscription) => workspaceTierForStripeSubscriptionStatus(subscription.status) === "paid");
  // Existing duplicates need operator cancellation/refund review. Never revoke
  // access merely because one duplicate ended, nor silently cancel a charge.
  if (entitled.length > 1) console.error("[billing] duplicate subscriptions require reconciliation", { category: "duplicate_subscriptions", workspaceId, subscriptionIds: entitled.map((subscription) => subscription.id) });
  return entitled.find((subscription) => subscription.id === authoritativeId)
    ?? entitled.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id))[0]
    ?? null;
}
