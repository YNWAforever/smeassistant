import "server-only";
import type { Pool } from "pg";
import { getPool } from "../db/client";
import { artifactRepository } from "./artifacts";
import type { LockedOffer } from "../workspace/offer-scope";
import { OfferError } from "../workspace/offers";

/** The offer lock serializes all channels, including legacy mixed-case dedupe keys. */
async function openPromotion(locked: LockedOffer, template: string, key: string, evidence: object) {
  const { client, offer } = locked;
  // Approval holds KEY SHARE on the action while waiting for this offer.
  // The refresh below changes no referenced key (dedupe_key has a partial
  // unique index), so both lookup and refresh can coexist with that lock.
  const { rows } = await client.query<{
    id: string; location_id: string | null; dedupe_key: string; revision: string | null; source: string;
  }>(
    `SELECT id, location_id, dedupe_key, evidence->>'offer_revision' AS revision, source
       FROM actions WHERE workspace_id=$1 AND offer_id=$2 AND template_key=$3
        AND action_state NOT IN ('completed','dismissed','cancelled','expired')
      FOR NO KEY UPDATE`,
    [offer.workspaceId, offer.id, template],
  );
  const current = rows[0];
  if (!current) return null;
  if (rows.length !== 1 || current.location_id !== offer.locationId || current.source !== "owner_objective" ||
      current.dedupe_key.toLowerCase() !== key) throw new OfferError("offer_changed");
  // Re-confirmation can change the title without moving the offer. Refresh
  // open action evidence only. Historical output versions retain their bindings.
  if (current.revision !== String(offer.revision) || current.dedupe_key !== key) {
    await client.query("UPDATE actions SET evidence=$2::jsonb, dedupe_key=$3, updated_at=now() WHERE id=$1",
      [current.id, JSON.stringify(evidence), key]);
  }
  return { id: current.id, created: false };
}

/** Called only after persisted action/evidence authorization in the route. */
export function actionMutationRepository(client?: Pick<Pool, "query">) {
  const db = () => client ?? getPool();
  return {
    async patch(
      actionId: string,
      workspaceId: string,
      patch: Record<string, unknown>,
    ) {
      const allowed = new Set([
        "action_state",
        "completed_at",
        "assignee_user_id",
        "due_at",
        "provided_inputs",
        "updated_at",
      ]);
      const entries = Object.entries(patch);
      if (!entries.length || entries.some(([key]) => !allowed.has(key)))
        throw new Error("invalid_action_patch");
      if (
        (await artifactRepository(db()).actionScope(actionId))?.workspaceId !==
        workspaceId
      )
        throw new Error("action_not_found");
      try {
        const result = await db().query(
          `UPDATE actions SET ${entries.map(([key], i) => `${key}=$${i + 3}`).join(",")} WHERE id=$1 AND workspace_id=$2 RETURNING id`,
          [
            actionId,
            workspaceId,
            ...entries.map(([key, value]) =>
              key === "provided_inputs" ? JSON.stringify(value) : value,
            ),
          ],
        );
        if (!result.rows.length) throw new Error("action_not_found");
      } catch {
        throw new Error("action_update_failed");
      }
    },
    async createObjective(
      row: Record<string, unknown>,
      locked?: LockedOffer,
    ): Promise<{ id: string; created: boolean }> {
      if (row.offer_id != null || locked) {
        if (!locked || locked.intent !== "promote" || locked.client !== client) throw new OfferError("offer_inactive");
        const { offer } = locked;
        const template = row.template_key;
        if (offer.workspaceId !== row.workspace_id || offer.id !== row.offer_id || offer.locationId !== row.location_id ||
            (template !== "offer-instagram-post" && template !== "offer-google-post")) throw new OfferError("offer_changed");
        const key = `offer:${offer.id}:${template}`;
        const evidence = { ...(row.evidence as object), offer_revision: offer.revision };
        const existing = await openPromotion(locked, template, key, evidence);
        if (existing) return existing;
        row = { ...row, evidence, dedupe_key: key };
      }
      const keys = [
        "workspace_id",
        "location_id",
        "template_key",
        "source",
        "source_finding_keys",
        "title",
        "summary",
        "evidence",
        "priority",
        "priority_score",
        "priority_factors",
        "effort_minutes",
        "required_inputs",
        "provided_inputs",
        "action_state",
        "measurement_state",
        "capability",
        "dedupe_key",
        "offer_id",
      ];
      const json = new Set([
        "title",
        "summary",
        "evidence",
        "priority_factors",
        "required_inputs",
        "provided_inputs",
      ]);
      // Keep the immutable actions_open_dedupe_idx predicate exactly equivalent.
      // required_inputs is JSONB; source_finding_keys is a PostgreSQL text array.
      try {
        const created = await db().query<{ id: string }>(
          `INSERT INTO actions(${keys.join(",")}) SELECT ${keys.map((_, i) => `$${i + 1}`).join(",")} WHERE $2::uuid IS NULL OR EXISTS(SELECT 1 FROM locations WHERE id=$2 AND workspace_id=$1)
      ON CONFLICT (dedupe_key) WHERE action_state NOT IN ('completed','dismissed','cancelled','expired') DO NOTHING RETURNING id`,
          keys.map((key) =>
            json.has(key) ? JSON.stringify(row[key]) : row[key],
          ),
        );
        if (created.rows[0]) return { id: created.rows[0].id, created: true };
        // Never fall back to an unbound dedupe-key lookup for an offer.
        if (locked) throw new OfferError("offer_changed");
        const existing = (
          await db().query<{ id: string }>(
            "SELECT id FROM actions WHERE workspace_id=$1 AND dedupe_key=$2 AND action_state IN ('recommended','needs_input','ready','in_progress') LIMIT 1",
            [row.workspace_id, row.dedupe_key],
          )
        ).rows[0];
        if (!existing) throw new Error("action_create_failed");
        return { id: existing.id, created: false };
      } catch (error) {
        if (error instanceof OfferError) throw error;
        throw new Error("action_create_failed");
      }
    },
  };
}
