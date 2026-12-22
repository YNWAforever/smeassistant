import "server-only";

import type { Pool } from "pg";

import { getPool } from "../db/client";

export interface CampaignReliability {
  runs: number;
  providerAttempts: number;
  unconfirmedReservations: number;
  correctionAttempts: number;
  correctedRuns: number;
  failedRuns: number;
  outstandingUsageRuns: number;
  p95LatencyMs: number | null;
  completeCostUsd: number | null;
  partialCostUsd: number | null;
  runsWithoutCompleteCost: number;
}

/** Cross-workspace aggregate for authenticated operator surfaces. */
export async function readCampaignReliability(db: Pick<Pool, "query"> = getPool()): Promise<CampaignReliability> {
  const { rows } = await db.query<CampaignReliability>(`
    WITH campaign_runs AS (
      SELECT r.id, r.workspace_id, r.state, r.started_at, r.finished_at, r.cost_usd,
             r.input #>> '{provider_usage,status}' IN ('pending','unknown','partial') AS usage_outstanding,
             attempts.observed AS provider_attempts, attempts.unconfirmed AS unconfirmed_reservations,
             attempts.known_cost_usd
      FROM action_runs r
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE attempted) AS observed,
               count(*) FILTER (WHERE state = 'pending') AS unconfirmed,
               sum(estimated_cost::numeric) FILTER (
                 WHERE attempted AND jsonb_typeof(estimated_cost) = 'number'
               ) AS known_cost_usd
        FROM (
          SELECT attempt.value->>'state' AS state, attempt.value->'costUsd' AS estimated_cost,
                 -- These reasons record a local refusal in invokeProviderAttempt.
                 attempt.value->>'state' IN ('reported','rejected','unknown')
                   AND coalesce(attempt.value->>'reason','') NOT IN (
                     'ai_paused','provider_unconfigured','deadline_before_dispatch'
                   ) AS attempted
          FROM jsonb_each(
            CASE WHEN jsonb_typeof(r.input #> '{provider_usage,attempts}') = 'object'
                 THEN r.input #> '{provider_usage,attempts}' ELSE '{}'::jsonb END
          ) AS attempt
        ) classified
      ) attempts
      WHERE r.agent_key = 'promotion_copy' AND jsonb_typeof(r.input->'campaign') = 'object'
    ), corrections AS (
      SELECT e.workspace_id, e.entity_id,
             bool_or(e.payload #> '{length_correction,corrected}' = 'true'::jsonb) AS corrected
      FROM audit_events e
      JOIN campaign_runs r ON r.workspace_id = e.workspace_id AND r.id = e.entity_id
      WHERE e.entity_type = 'action_run' AND e.event IN ('run.succeeded','run.failed')
        AND jsonb_typeof(e.payload->'length_correction') = 'object'
        AND jsonb_typeof(e.payload #> '{length_correction,limit}') = 'number'
        AND jsonb_typeof(e.payload #> '{length_correction,original}') = 'number'
        AND jsonb_typeof(e.payload #> '{length_correction,final}') IN ('number','null')
        AND jsonb_typeof(e.payload #> '{length_correction,corrected}') = 'boolean'
      GROUP BY e.workspace_id, e.entity_id
    )
    SELECT count(*)::int AS "runs",
           coalesce(sum(r.provider_attempts),0)::int AS "providerAttempts",
           coalesce(sum(r.unconfirmed_reservations),0)::int AS "unconfirmedReservations",
           count(c.entity_id)::int AS "correctionAttempts",
           count(*) FILTER (WHERE c.corrected)::int AS "correctedRuns",
           count(*) FILTER (WHERE r.state IN ('failed','timed_out'))::int AS "failedRuns",
           count(*) FILTER (WHERE r.usage_outstanding)::int AS "outstandingUsageRuns",
           percentile_cont(0.95) WITHIN GROUP (
             ORDER BY (extract(epoch FROM (r.finished_at - r.started_at)) * 1000)::float8
           ) FILTER (WHERE r.finished_at >= r.started_at) AS "p95LatencyMs",
           sum(r.cost_usd)::float8 AS "completeCostUsd",
           sum(r.known_cost_usd) FILTER (WHERE r.cost_usd IS NULL)::float8 AS "partialCostUsd",
           count(*) FILTER (WHERE r.cost_usd IS NULL)::int AS "runsWithoutCompleteCost"
    FROM campaign_runs r
    LEFT JOIN corrections c ON c.workspace_id = r.workspace_id AND c.entity_id = r.id
  `);
  return rows[0];
}
