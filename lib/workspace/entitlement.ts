import { deliveryAllowanceForTier, isWorkspaceTier, WORKSPACE_TIERS, type WorkspaceTier } from "@/lib/commercial/allowance";

/**
 * The tier shape, its runtime guard and the per-period delivery allowance live
 * in `lib/commercial/allowance.ts`, which imports nothing from the vendored
 * `@sme-scanner/*` packages. This module re-exports them so existing callers
 * keep one import, and adds the Stripe mapping and the paid check, which need
 * nothing else.
 */
export { deliveryAllowanceForTier, isWorkspaceTier, WORKSPACE_TIERS };
export type { WorkspaceTier };

const STRIPE_ENTITLED_STATUSES = new Set(["active", "trialing", "past_due"]);
const STRIPE_UNENTITLED_STATUSES = new Set([
  "incomplete",
  "incomplete_expired",
  "canceled",
  "unpaid",
  "paused",
]);

/**
 * Translate Stripe's subscription lifecycle into this product's two-tier
 * entitlement model.
 *
 * `past_due` deliberately keeps access during Stripe's payment-retry window;
 * terminal/non-billing states lose paid access. Unknown or malformed statuses
 * return null so the webhook can fail and retry rather than guessing at a
 * money-moving authorization decision.
 */
export function workspaceTierForStripeSubscriptionStatus(status: unknown): WorkspaceTier | null {
  if (typeof status !== "string") return null;
  if (STRIPE_ENTITLED_STATUSES.has(status)) return "paid";
  if (STRIPE_UNENTITLED_STATUSES.has(status)) return "lite";
  return null;
}

/**
 * Fail closed: a missing workspace, null tier, lookup error, or unknown future
 * tier must never be treated as paid. New paid tiers must be added explicitly
 * to this authorization boundary instead of inheriting access by being merely
 * "not lite".
 */
export function isWorkspacePaid(tier: string | null | undefined): boolean {
  return tier === "paid";
}
