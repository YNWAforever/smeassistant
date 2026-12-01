-- Run on the verified pilot database. The default shows the current HK ISO
-- week and pending rows from older weeks. For one week only, replace
-- NULL::text with a week label such as '2026-W48'::text. Status is current.
-- An invalid ISO week produces an invalid_week row with blank counts.
-- 28 December is always in its year's final ISO week.
WITH week_selection AS (
  SELECT CASE
           WHEN requested_week IS NULL THEN to_char(checked_at AT TIME ZONE 'Asia/Hong_Kong', 'IYYY-"W"IW')
           WHEN requested_week ~ '^[0-9]{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$' AND left(requested_week, 4) <> '0000' THEN
             CASE WHEN right(requested_week, 2)::integer <= extract(week FROM make_date(left(requested_week, 4)::integer, 12, 28))
                  THEN requested_week END
         END AS week,
         requested_week IS NULL AS include_older_pending,
         checked_at
    FROM (SELECT NULL::text AS requested_week, statement_timestamp() AS checked_at) input
), settings AS (
  SELECT *, CASE WHEN week IS NOT NULL THEN 0 END AS empty_count
    FROM week_selection
), selected_outbox AS (
  SELECT m.dedupe_key AS week, m.user_id, m.state, m.hold_reason, m.next_attempt_at, m.lease_until, m.expires_at, m.last_error
    FROM public.mail_outbox m
    JOIN settings s ON m.dedupe_key = s.week
   WHERE m.kind = 'weekly_task'
  UNION ALL
  SELECT m.dedupe_key AS week, m.user_id, m.state, m.hold_reason, m.next_attempt_at, m.lease_until, m.expires_at, m.last_error
    FROM public.mail_outbox m
   CROSS JOIN settings s
   WHERE s.include_older_pending
     AND m.kind = 'weekly_task'
     AND m.dedupe_key < s.week
     AND m.state IN ('queued', 'retry', 'sending')
), claim_status AS (
  SELECT m.*, s.checked_at,
         CASE
           WHEN m.state IN ('queued', 'retry') AND m.next_attempt_at <= s.checked_at THEN m.next_attempt_at
           WHEN m.state = 'sending' AND m.lease_until < s.checked_at THEN m.lease_until
         END AS claimable_at,
         CASE
           WHEN m.state IN ('queued', 'retry') THEN m.next_attempt_at
           WHEN m.state = 'sending' THEN m.lease_until
         END AS claim_timer_at
    FROM selected_outbox m
   CROSS JOIN settings s
), state_counts AS (
  SELECT m.week, m.state, m.hold_reason, count(*) AS rows,
         count(m.claimable_at) FILTER (WHERE m.state IN ('queued', 'retry')) AS due_for_claim,
          count(*) FILTER (WHERE m.state = 'sending' AND m.lease_until >= m.checked_at) AS active_leases,
         count(m.claimable_at) FILTER (WHERE m.state = 'sending') AS reclaimable_leases,
         count(*) FILTER (WHERE m.state IN ('queued', 'retry', 'sending') AND m.expires_at <= m.checked_at) AS past_week_end,
         min(m.claimable_at) AS oldest_claimable_at,
         min(m.next_attempt_at) FILTER (WHERE m.state IN ('queued', 'retry') AND m.next_attempt_at > m.checked_at) AS next_attempt_due_at,
         min(m.lease_until) FILTER (WHERE m.state = 'sending' AND m.lease_until >= m.checked_at) AS next_lease_end_at,
         count(*) FILTER (WHERE m.state = 'sending' AND m.lease_until IS NULL) AS missing_lease_deadlines,
         count(m.claimable_at) FILTER (WHERE m.expires_at > m.checked_at) AS claimable_before_week_end,
         count(*) FILTER (WHERE m.expires_at > m.checked_at AND m.claim_timer_at >= m.expires_at) AS scheduled_at_or_after_week_end,
         min(m.expires_at) FILTER (WHERE m.state IN ('queued', 'retry', 'sending') AND m.expires_at > m.checked_at) AS next_week_end_at
    FROM claim_status m
   GROUP BY m.week, m.state, m.hold_reason
), failure_categories AS (
  SELECT week, state, hold_reason,
         CASE
           WHEN last_error IS NULL OR btrim(last_error) = '' THEN 'missing_error'
           WHEN last_error IN ('deliver_exception', 'provider_response_missing_id', 'network_error', 'timed_out', 'unknown_error') THEN last_error
           WHEN last_error = 'provider_http_429' THEN 'provider_rate_limit'
           WHEN last_error ~ '^provider_http_4[0-9]{2}$' THEN 'provider_http_4xx'
           WHEN last_error ~ '^provider_http_5[0-9]{2}$' THEN 'provider_http_5xx'
           ELSE 'other_error'
         END AS category
    FROM selected_outbox
   WHERE state IN ('retry', 'dead')
), failure_counts AS (
  SELECT week, state, hold_reason, jsonb_object_agg(category, rows) AS failures_by_category
    FROM (
      SELECT week, state, hold_reason, category, count(*) AS rows
        FROM failure_categories
       GROUP BY week, state, hold_reason, category
    ) counts
   GROUP BY week, state, hold_reason
), duplicate_counts AS (
  SELECT week, count(*) AS duplicate_owner_weeks
    FROM (SELECT week, user_id FROM selected_outbox GROUP BY week, user_id HAVING count(*) > 1) duplicates
   GROUP BY week
), reported_weeks AS (
  SELECT week FROM settings
  UNION
  SELECT week FROM state_counts
)
SELECT w.week, s.checked_at,
       CASE WHEN w.week IS NULL THEN 'invalid_week' ELSE COALESCE(c.state, 'empty') END AS state, c.hold_reason,
       COALESCE(c.rows, s.empty_count) AS rows, COALESCE(c.due_for_claim, s.empty_count) AS due_for_claim,
       COALESCE(c.reclaimable_leases, s.empty_count) AS reclaimable_leases,
        COALESCE(c.active_leases, s.empty_count) AS active_leases, COALESCE(c.past_week_end, s.empty_count) AS past_week_end,
       COALESCE(d.duplicate_owner_weeks, s.empty_count) AS duplicate_owner_weeks,
       c.oldest_claimable_at, c.next_attempt_due_at, c.next_lease_end_at,
       COALESCE(c.missing_lease_deadlines, s.empty_count) AS missing_lease_deadlines,
       COALESCE(c.claimable_before_week_end, s.empty_count) AS claimable_before_week_end,
       COALESCE(c.scheduled_at_or_after_week_end, s.empty_count) AS scheduled_at_or_after_week_end,
       c.next_week_end_at,
       CASE WHEN w.week IS NOT NULL THEN COALESCE(f.failures_by_category, '{}'::jsonb) END AS failures_by_category
  FROM settings s
 CROSS JOIN reported_weeks w
  LEFT JOIN state_counts c ON c.week = w.week
  LEFT JOIN failure_counts f ON f.week = c.week AND f.state = c.state AND f.hold_reason IS NOT DISTINCT FROM c.hold_reason
  LEFT JOIN duplicate_counts d ON d.week = w.week
 ORDER BY w.week DESC, c.state, c.hold_reason;
