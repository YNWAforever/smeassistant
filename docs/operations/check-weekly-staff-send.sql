-- For the authorised G1 staff send on the verified pilot database, set the
-- four inputs below. Keep the result with the dispatch and inbox observation.
-- The output contains aggregate counts, status and a timestamp.
-- An invalid ISO week produces an invalid_week row with blank counts.
-- 28 December is always in its year's final ISO week.
WITH input AS (
  SELECT NULL::text AS requested_week, NULL::uuid AS staff_user_id,
         NULL::text AS staff_address, NULL::text AS expected_locale
), settings AS (
  SELECT CASE
           WHEN requested_week ~ '^[0-9]{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$' AND left(requested_week, 4) <> '0000' THEN
             CASE WHEN right(requested_week, 2)::integer <= extract(week FROM make_date(left(requested_week, 4)::integer, 12, 28))
                  THEN requested_week END
         END AS week,
         staff_user_id, staff_address, expected_locale
    FROM input
   WHERE requested_week IS NOT NULL
     AND staff_user_id IS NOT NULL
     AND nullif(btrim(staff_address), '') IS NOT NULL
     AND expected_locale IN ('zh-HK', 'zh-TW', 'en')
), receipts AS (
  SELECT s.week, m.state, m.hold_reason, m.sent_at,
         m.user_id = s.staff_user_id AS staff_row,
         m.state = 'sent'
           AND m.user_id = s.staff_user_id
           AND lower(btrim(m.to_address)) = lower(btrim(s.staff_address))
           AND m.locale = s.expected_locale
           AND m.sent_at IS NOT NULL
           AND nullif(btrim(m.provider_message_id), '') IS NOT NULL AS matching_receipt
    FROM settings s
    LEFT JOIN public.mail_outbox m ON m.kind = 'weekly_task' AND m.dedupe_key = s.week
), totals AS (
  SELECT week,
         count(*) FILTER (WHERE staff_row) AS staff_weekly_rows,
         count(*) FILTER (WHERE staff_row AND state = 'held' AND hold_reason = 'experiment_control') AS staff_control_holds,
         count(*) FILTER (WHERE state = 'sent') AS sent_weekly_rows,
         count(*) FILTER (WHERE matching_receipt) AS matching_staff_receipts,
         min(sent_at) FILTER (WHERE matching_receipt) AS staff_accepted_at,
         min(state) FILTER (WHERE staff_row) AS staff_state,
         min(hold_reason) FILTER (WHERE staff_row AND state = 'held') AS staff_hold_reason,
         count(*) FILTER (WHERE NOT staff_row AND state IN ('queued', 'retry', 'sending')) AS other_pending_weekly_rows
    FROM receipts
   GROUP BY week
), timing AS (
  SELECT *, to_date(week || '-1', 'IYYY-"W"IW-ID') AS local_week_start,
         staff_accepted_at AT TIME ZONE 'Asia/Hong_Kong' AS local_accepted_at
    FROM totals
)
SELECT week,
       CASE WHEN week IS NOT NULL THEN staff_weekly_rows END AS staff_weekly_rows,
       CASE WHEN week IS NOT NULL THEN staff_control_holds END AS staff_control_holds,
       CASE WHEN week IS NOT NULL THEN sent_weekly_rows END AS sent_weekly_rows,
       CASE WHEN week IS NOT NULL THEN matching_staff_receipts END AS matching_staff_receipts,
       staff_accepted_at,
       CASE WHEN staff_weekly_rows = 1 THEN staff_state END AS staff_state,
       CASE WHEN staff_weekly_rows = 1 THEN staff_hold_reason END AS staff_hold_reason,
       CASE
         WHEN week IS NULL THEN 'invalid_week'
         WHEN staff_weekly_rows = 0 THEN 'absent'
         WHEN staff_weekly_rows > 1 THEN 'multiple_rows'
         WHEN matching_staff_receipts = 1 THEN 'matched'
         WHEN staff_state = 'sent' THEN 'receipt_mismatch'
         WHEN staff_state IN ('queued', 'retry', 'sending') THEN 'pending'
         ELSE staff_state
       END AS staff_receipt_status,
       CASE WHEN week IS NOT NULL THEN other_pending_weekly_rows END AS other_pending_weekly_rows,
       CASE
         WHEN staff_weekly_rows <> 1 OR staff_accepted_at IS NULL THEN NULL
         WHEN local_accepted_at < local_week_start THEN 'before_week'
         WHEN local_accepted_at >= local_week_start + 7 THEN 'after_week'
         ELSE 'within_week'
       END AS staff_receipt_timing
  FROM timing;
