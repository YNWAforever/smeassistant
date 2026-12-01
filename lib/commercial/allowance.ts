/**
 * The tier shape and its delivery allowance, kept in a module with no runtime
 * imports from the vendored `@sme-scanner/*` packages.
 *
 * Why that matters: `packages/region` has no `"type": "module"`, so under plain
 * `tsx` it loads as CommonJS and its named exports (`MARKETS`) are unavailable.
 * The app resolves it fine because Next and Vitest bundle it, but an operator
 * script runs on bare `tsx`, so anything it imports must stay free of that
 * chain — before this module existed, `ops:run-health` and `ops:status` crashed
 * with "does not provide an export named 'MARKETS'" before printing anything.
 *
 * `lib/commercial/contract.ts` imports these values rather than restating them,
 * so the number still has exactly one home.
 */
export const WORKSPACE_TIERS = ["lite", "paid"] as const;
export type WorkspaceTier = (typeof WORKSPACE_TIERS)[number];

export const DELIVERY_ALLOWANCE: Record<WorkspaceTier, number | null> = {
  lite: 3,
  paid: null,
};

export function deliveryAllowanceForTier(tier: WorkspaceTier): number | null {
  return DELIVERY_ALLOWANCE[tier];
}

const WORKSPACE_TIER_SET = new Set<string>(WORKSPACE_TIERS);

/**
 * Runtime guard for every boundary that accepts a tier from JSON, Stripe, or
 * the database. Tier strings are authorization inputs: a typo must not become
 * a new paid plan by accident.
 */
export function isWorkspaceTier(value: unknown): value is WorkspaceTier {
  return typeof value === "string" && WORKSPACE_TIER_SET.has(value);
}
