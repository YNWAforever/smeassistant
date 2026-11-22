# Weekly task email — operator runbook

Phase 21 built this behind two independent gates. **Nothing sends until an operator does each step below.** This runbook is for the operator staging the pilot cohort; it does not authorize sending to real owners by itself.

## What will send, and what will not

- At most **one** email per owner per ISO week, only to owners who turned the switch on, and only when one of their shops has an open task.
- Nothing on a week with no open task. No email to a control-arm owner. No email to an owner who opted out, left the workspace, or is outside the recipient allowlist.
- The sender re-checks all of that at send time; a fact that changed after enqueue is honoured.
- No open or click tracking exists. Success is measured by delivered work in `report:pilot`, not by engagement.

## Preconditions

| Item | Value / check |
|---|---|
| Migration | `0029_pilot_weekly_email.sql` applied to the target database. Verify locally with `corepack pnpm db:verify`; on a hosted database run `docs/operations/check-missing-columns.sql` and expect no missing column. |
| Template approval | `APPLICATION_MAIL_APPROVED=2026-11-mail-v3` (must equal `MAIL_TEMPLATES_VERSION`). |
| Provider | `RESEND_API_KEY`, `REPORT_EMAIL_FROM`, `APP_ORIGIN` (absolute http(s) origin), `MAIL_UNSUBSCRIBE_SECRET` (≥ 32 bytes). |
| Test recipients | `MAIL_RECIPIENT_ALLOWLIST` set to staff addresses for the staged send. Unset means no allowlist restriction. |
| Weekly pass | `WEEKLY_TASK_MAIL_ENABLED` unset or anything other than exactly `1` means the pass never enqueues. |
| Batch size | `WEEKLY_TASK_MAIL_BATCH` (optional, default 200, maximum 1000) caps how many owners one tick considers. The Monday window is 60 minutes and the cron ticks every 5, so the default already covers ~2,400 owners an hour. |
| Owner consent | The owner switched on **Settings → Notifications → My emails → One task for the week**. Nothing sends without that. |

## Staging sequence

1. **Schema only.** Apply 0029, run the missing-columns check, and confirm `report:pilot` still runs. No flag yet.
2. **Mail open, weekly pass closed.** Set the approval version and provider variables, keep `WEEKLY_TASK_MAIL_ENABLED` unset. Existing scan mail is now live; no weekly row can exist.
3. **One staged week.** Set `MAIL_RECIPIENT_ALLOWLIST` to staff addresses, then set `WEEKLY_TASK_MAIL_ENABLED=1` shortly before a Monday 09:00 (`Asia/Hong_Kong`). The pass runs only inside that hour, from the existing cron dispatch.
4. **Read the result** with the queries below. Expect one row per opted-in staff owner, `sent` or `held` with an explainable reason.
5. **Widen deliberately.** Remove or extend the allowlist only after step 4 is understood. Reverting the flag is the off switch.

The window is deliberately narrow: there is no "send now" trigger, so a miss means waiting for the next Monday. That is the price of never mailing a stale week. The dispatch response reports the pass as `weekly: { state, considered, enqueued, held, failed, deferred }`; if `deferred` is true the tick ran out of its 60-second budget and the rest waits for the next tick, which is safe because the week's rows are deduplicated.

## Verification queries (read-only)

```sql
-- This week's weekly rows, by state and hold reason.
SELECT state, coalesce(hold_reason, '—') AS hold_reason, count(*)
  FROM mail_outbox
 WHERE kind = 'weekly_task' AND dedupe_key = '2026-W47'
 GROUP BY 1, 2 ORDER BY 1, 2;

-- One row per owner: nothing here should exceed 1.
SELECT user_id, count(*) FROM mail_outbox
 WHERE kind = 'weekly_task' AND dedupe_key = '2026-W47'
 GROUP BY 1 HAVING count(*) > 1;

-- Arm split of the cohort (assignment is frozen at import).
SELECT email_arm, count(*) FROM owner_pilot_enrollments
 WHERE cohort = '<cohort>' GROUP BY 1;

-- Anything dead or stuck: investigate before widening.
SELECT state, count(*) FROM mail_outbox
 WHERE kind = 'weekly_task' GROUP BY 1;
```

`experiment_control` hold counts are expected and healthy: they are control-arm owners who opted in. `not_member`, `opted_out` and `no_address` indicate stale consent or membership; `mail_unapproved` means the approval value or provider variables are wrong.

## Rollback

- **Stop new weekly enqueues:** unset `WEEKLY_TASK_MAIL_ENABLED`. Queued rows still deliver unless mail itself is closed.
- **Stop all mail:** unset `APPLICATION_MAIL_APPROVED`. Undelivered rows hold as `mail_unapproved`; nothing is deleted and no schema change is needed.
- **Owner-level:** the member's own switch, or the one-click unsubscribe in any delivered email, stops their weekly mail immediately.

## Cohort and analysis

Assign arms with the optional `email_arm` column in the enrolment CSV (`weekly_email`, `control`, `not_run`). An arm may be recorded after enrolment but is frozen once written; a re-import cannot move an owner between arms. Analyse by **original assignment**, including owners who never opened a message, using `report:pilot` — it prints an **EMAIL EXPERIMENT** section with owners, opt-ins, sends and holds per arm, while the decision variable stays delivered work, not engagement.
