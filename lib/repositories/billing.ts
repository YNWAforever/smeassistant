import "server-only";
import type { Pool, PoolClient } from "pg";
import type Stripe from "stripe";
import { getPool } from "../db/client";
import { withTransaction } from "../db/transaction";
import { workspaceReadRepository } from "./workspace-read";
import type { WorkspaceBillingRow } from "../owner/billing-authorization";
import { deliveryAllowanceForTier, type WorkspaceTier } from "../workspace/entitlement";
import { canonicalWorkspaceId } from "../commercial/workspace-id";

export interface BillingCheckout {
  workspace_id: string;
  attempt_id: string;
  checkout_params: Stripe.Checkout.SessionCreateParams;
  stripe_session_id: string | null;
}
export class BillingBusyError extends Error {}

/** Intent reservation commits before contacting Stripe. Lock callbacks reuse one
 * transaction client, never a second pool connection. Stripe work is bounded by
 * the caller's deadline; pg_try_advisory_xact_lock never queues competitors. */
export function billingRepository(pool?: Pool, client?: PoolClient) {
  const db = () => client ?? pool ?? getPool();
  const workspaceKey = (value: string): string => {
    const canonical = canonicalWorkspaceId(value);
    if (!canonical) throw new Error("billing_workspace_invalid");
    return canonical;
  };
  const transaction = <T>(run: (connection: PoolClient) => Promise<T>) =>
    client ? run(client) : withTransaction(run, pool ?? getPool());
  const repository = {
    async reserveCheckout(workspaceId: string, params: Stripe.Checkout.SessionCreateParams): Promise<BillingCheckout> {
      workspaceId = workspaceKey(workspaceId);
      const result = await db().query<BillingCheckout>(
        `INSERT INTO workspace_billing_checkouts(workspace_id,checkout_params) VALUES($1,$2)
         ON CONFLICT(workspace_id) DO UPDATE SET workspace_id=EXCLUDED.workspace_id
         RETURNING workspace_id,attempt_id,checkout_params,stripe_session_id`, [workspaceId, params],
      );
      return result.rows[0];
    },
    async checkout(workspaceId: string): Promise<BillingCheckout | null> {
      workspaceId = workspaceKey(workspaceId);
      return (await db().query<BillingCheckout>(
        "SELECT workspace_id,attempt_id,checkout_params,stripe_session_id FROM workspace_billing_checkouts WHERE workspace_id=$1", [workspaceId],
      )).rows[0] ?? null;
    },
    async saveCheckout(workspaceId: string, attemptId: string, sessionId: string): Promise<void> {
      workspaceId = workspaceKey(workspaceId);
      const result = await db().query(
        `UPDATE workspace_billing_checkouts SET stripe_session_id=$3 WHERE workspace_id=$1 AND attempt_id=$2
         AND (stripe_session_id IS NULL OR stripe_session_id=$3) RETURNING workspace_id`, [workspaceId, attemptId, sessionId],
      );
      if (!result.rows.length) throw new Error("checkout_attempt_conflict");
    },
    async clearReconciledCheckout(workspaceId: string, attemptId: string): Promise<void> {
      workspaceId = workspaceKey(workspaceId);
      await db().query("DELETE FROM workspace_billing_checkouts WHERE workspace_id=$1 AND attempt_id=$2", [workspaceId, attemptId]);
    },
    async workspace(id: string): Promise<WorkspaceBillingRow | null> {
      id = workspaceKey(id);
      return (
        (
          await db().query<WorkspaceBillingRow>(
            "SELECT id,slug,market,tier,stripe_customer_id,stripe_subscription_id FROM workspaces WHERE id=$1",
            [id],
          )
        ).rows[0] ?? null
      );
    },
    async findWorkspace(workspaceId: string | null, customerId: string | null) {
      if (!workspaceId && !customerId) return null;
      const canonical = workspaceId === null ? null : canonicalWorkspaceId(workspaceId);
      if (workspaceId !== null && !canonical) return null;
      const rows = (
        await db().query<{ id: string; tier: string | null }>(
          canonical
            ? "SELECT id,tier FROM workspaces WHERE id=$1"
            : "SELECT id,tier FROM workspaces WHERE stripe_customer_id=$1",
          [canonical ?? customerId],
        )
      ).rows;
      if (rows.length > 1) throw new Error("ambiguous_stripe_customer");
      return rows[0] ?? null;
    },
    async applyTier(
      workspaceId: string,
      tier: WorkspaceTier,
      stripeEventId: string,
      subscriptionId?: string | null,
    ): Promise<void> {
      workspaceId = workspaceKey(workspaceId);
      await transaction(async (client) => {
        const workspace = (
          await client.query(
            "SELECT tier FROM workspaces WHERE id=$1 FOR UPDATE",
            [workspaceId],
          )
        ).rows[0];
        if (!workspace) throw new Error("billing_workspace_not_found");
        if (subscriptionId !== undefined) {
          await client.query("UPDATE workspaces SET stripe_subscription_id=$2 WHERE id=$1", [workspaceId, subscriptionId]);
        }
        const syncAllowance = () => client.query(
          `UPDATE workspace_usage u SET allowance = $2
             FROM workspaces w
            WHERE w.id = $1 AND u.workspace_id = w.id
              AND u.period = to_char(now() at time zone coalesce(w.timezone, 'Asia/Hong_Kong'), 'YYYY-MM')`,
          [workspaceId, deliveryAllowanceForTier(tier)],
        );
        if (workspace.tier === tier) {
          // Same-tier/legacy retries still heal a stale current-period snapshot.
          await syncAllowance();
          return;
        }
        const event = await client.query(
          `INSERT INTO workspace_tier_events(workspace_id,tier,source,stripe_event_id)
      VALUES($1,$2,'stripe_webhook',$3) ON CONFLICT(stripe_event_id) WHERE stripe_event_id IS NOT NULL DO NOTHING RETURNING id`,
          [workspaceId, tier, stripeEventId],
        );
        if (!event.rows.length) {
          const prior = (
            await client.query(
              "SELECT workspace_id FROM workspace_tier_events WHERE stripe_event_id=$1",
              [stripeEventId],
            )
          ).rows[0];
          if (prior?.workspace_id !== workspaceId)
            throw new Error("stripe_event_workspace_conflict");
        }
        // A legacy event may predate atomic writes. Reapply the freshly retrieved
        // current entitlement on retry while retaining its unique event history.
        await client.query("UPDATE workspaces SET tier=$2 WHERE id=$1", [
          workspaceId,
          tier,
        ]);
        // workspace_usage.allowance is a per-period snapshot taken from the tier
        // when the row is first created, and export_output_version enforces THAT
        // column rather than the live tier. Without this, an upgrade paid for
        // mid-month left the workspace capped at 3 for the rest of the month
        // while the billing card advertised unlimited -- and a mid-month
        // downgrade kept unlimited exports until the period rolled over.
        //
        // Reconciling here rather than deriving at check time is deliberate: the
        // gate lives in export_output_version, whose definition
        // scripts/neon/catalog.ts pins by pg_get_functiondef against the frozen
        // legacy catalog, so CREATE OR REPLACE on it would fail db:verify unless
        // that core ledger function stopped being pinned. The column stays
        // authoritative and the read model keeps reading it, so the card can
        // never promise an allowance the gate will refuse.
        //
        // The period expression matches export_output_version's exactly. No row
        // yet for this period is fine: it is created later from the live tier.
        await syncAllowance();
      });
    },
    async saveCustomer(workspaceId: string, customerId: string): Promise<void> {
      workspaceId = workspaceKey(workspaceId);
      const result = await db().query(
        "UPDATE workspaces SET stripe_customer_id=$2 WHERE id=$1 AND (stripe_customer_id IS NULL OR stripe_customer_id=$2) RETURNING id",
        [workspaceId, customerId],
      );
      if (!result.rows.length) throw new Error("stripe_customer_conflict");
    },
    async tierEvents(workspaceId: string, limit = 10) {
      workspaceId = workspaceKey(workspaceId);
      if (!Number.isSafeInteger(limit) || limit < 0)
        throw new Error("invalid_page_limit");
      return (
        await db().query<{
          id: string;
          tier: string;
          source: string;
          stripe_event_id: string | null;
          created_at: string;
        }>(
          "SELECT id,tier,source,stripe_event_id,created_at::text FROM workspace_tier_events WHERE workspace_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2",
          [workspaceId, limit],
        )
      ).rows;
    },
    usage(workspaceId: string, period: string) {
      return workspaceReadRepository(db()).usage(workspaceKey(workspaceId), period);
    },
  };
  return {
    ...repository,
    async withBillingLock<T>(workspaceId: string, run: (locked: typeof repository) => Promise<T>): Promise<T> {
      workspaceId = workspaceKey(workspaceId);
      return transaction(async (connection) => {
        await connection.query("SET LOCAL statement_timeout = '5s'; SET LOCAL idle_in_transaction_session_timeout = '30s'");
        const lock = await connection.query<{ locked: boolean }>(
          "SELECT pg_try_advisory_xact_lock(1112099916, hashtext($1)) AS locked", [workspaceId],
        );
        if (!lock.rows[0]?.locked) throw new BillingBusyError("billing_busy");
        return run(billingRepository(pool, connection));
      });
    },
  };
}
