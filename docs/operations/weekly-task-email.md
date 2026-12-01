# Weekly task email — operator runbook

Phase 21 built this behind two independent gates. **Nothing sends until an operator does each step below.** This runbook is for the operator staging the pilot cohort; it does not authorize sending to real owners by itself.

## What will send, and what will not

- At most **one** email per owner per ISO week, only to owners who turned the switch on, and only when one of their shops has an open task.
- Nothing on a week with no open task. No email to a control-arm owner. No email to an owner who opted out, left the workspace, or is outside the recipient allowlist.
- Before calling the provider, the sender rechecks consent, eligibility and the task link stored in the outbox. A completed, dismissed or out-of-scope task, or a link made obsolete by a rename, holds as `kind_disabled`. Withdrawal from an assigned pilot arm also holds queued and later weekly reminders as `kind_disabled` until the owner has an active assignment. The held row keeps its owner-week slot and the sender clears its copied recipient address.
- No open or click tracking exists. Success is measured by delivered work in `report:pilot`, not by engagement.

## Preconditions

| Item | Value / check |
|---|---|
| Migration | Migrations `0029_pilot_weekly_email.sql` and `0030_pilot_email_assignment_time.sql` applied to the target database. Verify locally with `corepack pnpm db:verify`; on a hosted database run `docs/operations/check-missing-columns.sql` and expect no missing column. |
| Template approval | `APPLICATION_MAIL_APPROVED=2026-11-mail-v3` (must equal `MAIL_TEMPLATES_VERSION`). |
| Provider | `RESEND_API_KEY`, `REPORT_EMAIL_FROM`, `APP_ORIGIN` (absolute http(s) origin), `MAIL_UNSUBSCRIBE_SECRET` (≥ 32 bytes). |
| Test recipients | Set `MAIL_RECIPIENT_ALLOWLIST` to a nonempty comma-separated list of approved staff addresses. An unset value, blanks or commas alone disable recipient filtering. |
| Weekly pass | The pass enqueues only when `WEEKLY_TASK_MAIL_ENABLED` is `1` after trimming and the Monday enqueue window is open. |
| Enqueue batch | `WEEKLY_TASK_MAIL_BATCH` defaults to 200 and caps at 1,000 eligible owners per tick. Later ticks during the Monday hour skip owners who already have a row for the week. |
| Owner consent | The owner switched on **Settings → Notifications → My emails → One task for the week**. Nothing sends without that. |

## Staging sequence

1. **Schema only.** Apply the weekly-mail migrations through 0030, run the missing-columns check, and confirm `report:pilot` runs. No flag yet.
2. **Mail open to staff, weekly pass closed.** Set `MAIL_RECIPIENT_ALLOWLIST` to the approved staff addresses before opening application mail. Configure the provider and approval in that same release. Scan mail and any queued mail use the staff allowlist while `WEEKLY_TASK_MAIL_ENABLED` is unset.
3. **One staged week.** Keep the staff allowlist in place and set `WEEKLY_TASK_MAIL_ENABLED=1` shortly before a Monday 09:00 (`Asia/Hong_Kong`). The existing cron can enqueue weekly rows only during that hour.
4. **Read the result** with the queries below. Expect one row for the opted-in staff owner with an eligible task. Follow that row across ticks until it is `sent` or has an explained hold or failure.
5. **Record the outcome.** Complete the [staff send record](#record-the-staff-send-g1). Keep the staff allowlist for the staged test and record any separately authorised widening.

For an authorised staff test, check the proposed configuration and planned dispatch time locally. Set the intended values in the shell and run `corepack pnpm --silent mail:check-scope "<private-approved-list>" --expect weekly-window --at "<ISO-timestamp-with-offset>"`. Use a timestamp with seconds and `Z` or the Hong Kong offset `+08:00`. The command reports the ISO week, whether its enqueue window is open, and when the week expires. Success requires a matching recipient scope, an enabled weekly flag, an unpaused sender, locally valid mail settings, and an open window at that timestamp. Verify the effective release settings and the authorised inbox separately.

The Monday hour is the **enqueue window**. The existing five-minute cron also drains the shared mail queue outside that hour. It processes up to ten rows per tick across weekly and scan mail, subject to the shared time budget and any retries. A tick that reports an enqueue may deliver that row on a later tick. Weekly rows expire at the end of their ISO week in `Asia/Hong_Kong`.

At a five-minute cadence there are about 12 ticks during the enqueue hour, for up to 120 shared delivery attempts in that hour. Scan mail, retries and the shared time budget reduce the number available to weekly reminders. Use the outbox check to follow a backlog on later ticks.

The dispatch response reports `weekly: { state, considered, enqueued, held, failed, deferred }`. Weekly enqueue has an earlier deadline that reserves the final five seconds of the cron’s work budget for shared delivery. `deferred` means the enqueue budget or Monday window ended before the batch finished. The pass checks the window before starting each owner and before starting an outbox insert. An insert already started can finish, and its row can still be delivered after 10:00. `failed` counts owners whose lookups or writes failed for other reasons. Another tick in the same window can retry owners without a stored decision, or they can be considered the following Monday. `enqueued` includes newly recorded holds. Use the outbox state and `mail` in the response to confirm delivery. If the scheduler misses the enqueue hour, use the next Monday window.

## Verify the weekly outbox

Run the [weekly outbox check](check-weekly-task-mail.sql) on the verified pilot database. It shows the current ISO week in `Asia/Hong_Kong` and any older weekly rows still queued, retrying or sending. Set `requested_week` in the first CTE to see all states for one specific week. Use `YYYY-Www` with a week that exists in that ISO year. `invalid_week` gives blank counts. `empty` gives zero for a valid week with no rows. Its counts cover weekly mail across the target database. Use `report:pilot` for the cohort’s email-arm counts. It shows current opt-ins and owners with a matching task before send checks, alongside sent, held, dead and expired counts from assignment through the cutoff. Dead and expired rows enter the pack when the sender records that state. Here, `sent` means provider acceptance, `dead` means the sender ended delivery attempts in failure, and `expired` means the sender closed an undelivered row after its window. The pack’s **Weekly mail rows** line counts rows created from enrolment through the cutoff, including immediate holds. It shows how many had a recorded terminal outcome by then and how many did not. The count includes rows whose recorded send, hold, failure or expiry occurred after the cutoff. Use the outbox check to see today’s claim and lease states. The `not_run` row counts from enrolment. Earlier mail and mail from older assignments with unknown timing appear on separate lines. The hold reasons under each timing group add up to its held total, including holds before assignment and holds with unknown assignment timing. `experiment_control` is the deliberate hold for an opted-in control owner. Reasons such as `mail_unapproved`, `not_allowlisted` and `opted_out` identify the check that held the row.

| Output | How to read it |
|---|---|
| `state`, `hold_reason`, `rows` | `sent` means provider acceptance. `held` gives the reason the row was withheld. `dead` means delivery attempts ended in failure. `expired` means the week ended before delivery. |
| `due_for_claim` | Queued or retry rows whose next attempt is due. Compare successive dispatch ticks to see whether the backlog drains. |
| `reclaimable_leases` | Sending rows past their lease deadline. A later tick can reclaim them. |
| `active_leases` | Sending rows whose lease deadline is at or after `checked_at`. Together with reclaimable leases and missing lease deadlines, this accounts for all rows in `sending`. These counts describe the outbox at the time of the check. |
| `oldest_claimable_at` | The earliest due attempt or expired lease in the displayed week and state. Subtract it from `checked_at` to see how long the oldest row has been claimable. A blank means no row in that group is claimable. |
| `next_attempt_due_at` | The earliest scheduled attempt later than `checked_at` for queued or retry rows. The sender can claim those rows at or after their attempt time. |
| `next_lease_end_at` | The earliest sending lease deadline at or after `checked_at`. The sender can reclaim the row once a tick runs strictly after that deadline. |
| `missing_lease_deadlines` | Sending rows with no lease deadline. The normal claim query cannot reclaim them. Keep the aggregate output with the dispatch summary for investigation. |
| `past_week_end` | Open rows whose week has ended. The sender expires them when it claims them. These rows can also appear in the due or reclaimable counts. |
| `claimable_before_week_end` | Due queued or retry rows and reclaimable sending rows whose recorded week deadline is still ahead. The sender still evaluates eligibility on claim. |
| `scheduled_at_or_after_week_end` | Open rows with a future deadline and an attempt time or lease deadline at or after it. A later claim closes these rows as expired. A sender holding a current lease can still finish its active attempt. |
| `next_week_end_at` | Earliest future expiry recorded for an open row in the group. A blank means the group has no open row with a future expiry. |
| `duplicate_owner_weeks` | Expect zero. A nonzero count means the displayed rows contain more than one row for at least one owner in that week. Use an explicit week to check all its states. |
| `failures_by_category` | Counts by the latest stored error category for `retry` and `dead`. The categories add up to the row count for each group. Other states show `{}` and an invalid week leaves this field blank. |

In `failures_by_category`, `provider_rate_limit` means HTTP 429. `provider_http_4xx` covers the other provider client errors and `provider_http_5xx` covers provider server errors. `provider_response_missing_id` means the response lacked the ID used to record acceptance. `network_error` and `timed_out` describe transport failures. `deliver_exception` means an exception while processing the row. `missing_error`, `unknown_error` and `other_error` preserve counts when the stored error gives limited detail. The query emits category names only.

`experiment_control` is expected for an opted-in control owner. `not_member`, `opted_out` and `no_address` reflect the member’s current email eligibility. `mail_unapproved` points to template approval or provider configuration.

## Record the staff send (G1)

For a separately authorised staff send, use the [staff receipt check](check-weekly-staff-send.sql) alongside the aggregate outbox check. Replace the four `NULL` inputs in `settings` with the requested HK ISO week, authorised staff account UUID, allowlisted address and expected locale. Keep the casts. Run the query privately against the verified pilot database and save only the aggregate result. The query returns no rows until a week and staff account details are supplied. If the week is invalid, it shows `staff_receipt_status = invalid_week` with blank counts. Use a valid week before recording an `absent` result.

For the staff recipient, expect `staff_receipt_status = matched`, `staff_receipt_timing = within_week`, `staff_weekly_rows = 1`, `sent_weekly_rows = 1` and `matching_staff_receipts = 1`. The timing uses the inclusive Monday start and exclusive next Monday in `Asia/Hong_Kong`. If a matching receipt shows `before_week` or `after_week`, record the timing and investigate before marking G1 passed. Timing stays blank without exactly one staff row and a matching receipt. `pending` identifies a queued, retrying or sending row. `staff_state` gives the exact state, and `staff_hold_reason` gives the reason for a held row. `receipt_mismatch` means the staff row is marked sent and the address, locale, acceptance time or provider receipt failed the match. For the designated control test account, expect `held` with `experiment_control` and one `staff_control_holds`. `other_pending_weekly_rows` counts queued, retrying or sending rows for other accounts in the same week. Check the aggregate outbox if any need to be explained. `staff_accepted_at` is the sender’s recorded provider-acceptance time. Confirm arrival in the authorised staff inbox separately. Inspect the locale and task link before using one-click unsubscribe, then confirm the staff account’s weekly preference is off. A shared `mail.sent` dispatch count can also include scan mail. If a check fails, record the outcome and keep the current staff scope.

| Evidence | Result |
|---|---|
| HK ISO week and observation time (`Asia/Hong_Kong`) | |
| Verified target host and database, release SHA, approver | |
| Approved staff account code, expected locale and local weekly-window check | |
| Baseline outbox counts and dispatch `weekly` and `mail` summaries | |
| Final staff receipt status, timing, counts and recorded acceptance time | |
| Final outbox states and explanations for any holds | |
| Staff inbox arrival time, locale and task link check | |
| One-click unsubscribe and weekly preference observed off | |
| Decision and reason | |

Keep this record private. Use the staff account code and aggregate results, omitting addresses, authorization values, provider message IDs and unsubscribe URLs.

## Record an allowlist change

For a separately authorised change, record the reason and recipient scope before editing the allowlist. Capture the aggregate outbox check and dispatch summary against the same target and week before and after. The default outbox check also includes pending rows from older weeks. Read `active_leases`, `reclaimable_leases` and `missing_lease_deadlines` together when reviewing `sending` rows.

| Evidence | Result |
|---|---|
| HK ISO week, change time in `Asia/Hong_Kong`, verified target and release SHA | |
| Approver and reason for the change | |
| Previous and approved new scope, with counts and a private reference to the approved list | |
| Before the change, outbox counts by state and hold reason, lease counts, retry and dead categories, and `weekly` and `mail` dispatch summaries | |
| Local scope-check result, effective release recipient scope, weekly enqueue and sender pause settings | |
| After the next dispatch, check time, the same outbox counts and dispatch summaries, and explanations for differences | |
| Decision to keep, pause or restore the previous scope, with reason and follow-up | |

Before resuming a paused sender, compare the intended `MAIL_RECIPIENT_ALLOWLIST` with the exact approved scope. Run `corepack pnpm --silent mail:check-scope "<private-approved-list>"` with that intended value in the shell environment. The approved file accepts one address per line or a comma-separated list. The command reports counts and exits successfully only when the two normalized sets match. `unrestricted` means the configured value is unset, blank or comma-only, which removes recipient filtering. Keep the approved list in private storage. Compare against the effective release settings separately because the command reads only its local environment. The allowlist applies to scan mail as well as weekly mail. Use `MAIL_PAUSED=true` to stop new claims. A dispatch already in flight can finish under its original configuration. Use its dispatch record alongside the lease counts when confirming it ended. The shared `mail` summary covers weekly and scan mail. The outbox check covers weekly mail across the database and shows aggregate counts. Keep recipient addresses and provider details in their private operational records.

Each new claim checks the current allowlist. When an address is removed, a queued or retry row still within its send window becomes `held` with `not_allowlisted` if the earlier checks pass. The sender clears the stored recipient address. Additions can affect pending rows at their next claim. An existing held row keeps its recorded outcome and occupies that owner’s slot for the week, even when the address is later added. A subsequent Monday can create a new row if the owner is still eligible.

To withdraw a participant, preview the CSV with `status=withdrawn`, then apply it through the enrolment command. The preview leaves delivery eligibility unchanged. After apply, a queued reminder within its send window remains queued until the sender evaluates it. For an owner with no other effective active assignment, expect `held` with `kind_disabled` and a cleared recipient address if the earlier send checks pass. A row claimed after its send window ends is recorded as `expired`. The member’s weekly email preference stays recorded separately. [Enrolment commands](../ux/owner-weekly-pilot.md#enroll-owners-and-read-the-decision-report)

## Rollback

With the intended values in the shell, append `--expect paused` to the scope command to check that shared delivery is paused and weekly enqueue is disabled. Append `--expect drain-only` to check that shared delivery can claim rows, weekly enqueue is disabled, and application mail approval and provider configuration pass the local checks. Both modes require a matching approved recipient scope. The command checks configuration only. In drain-only mode, eligible scan mail can still enter the shared outbox. Confirm the same settings for the effective release and review the next dispatch and outbox results there.

- **Stop new weekly enqueues:** unset `WEEKLY_TASK_MAIL_ENABLED`. Queued rows still deliver unless mail itself is closed.
- **Pause delivery and keep pending rows:** set `MAIL_PAUSED=true`. The sender skips claims and returns `mail.paused`. The weekly pass can still enqueue during its window while the weekly flag is on. Unset `WEEKLY_TASK_MAIL_ENABLED` as well to stop new weekly decisions.
- **Drain pending rows only:** clear `MAIL_PAUSED` with the approved allowlist and mail approval in force. Keep `WEEKLY_TASK_MAIL_ENABLED` unset. The sender evaluates existing rows against current eligibility and expiry.
- **Close application mail approval:** unset `APPLICATION_MAIL_APPROVED`. As the sender claims pending rows, it records terminal `mail_unapproved` holds for rows that are still within their send window.
- **Owner-level:** the member's own switch, or the one-click unsubscribe in any delivered email, stops their weekly mail immediately.

## Cohort and analysis

Assign arms with the optional `email_arm` column in the enrolment CSV (`weekly_email`, `control`, `not_run`). An arm may be recorded after enrolment and is frozen once assigned. Enqueue and delivery apply the arm from its recorded effective time. Older rows with no assignment timestamp use the enrolment date for eligibility. An effective active control assignment holds the owner’s weekly mail across shops and cohorts. When an assigned owner withdraws, a new active assignment can restore eligibility once it takes effect. Use `report:pilot` to analyse by **original assignment**, including owners who never opened a message. **EMAIL EXPERIMENT** shows owners, opt-ins and terminal mail outcomes. **GATE DELIVERY BY EMAIL ARM** shows qualifying owner deliveries and the first matching reason among selected owners without one. The rows cover missing delivery role evidence, delivery in another role, an owner draft attempt only, and no recorded draft or delivery. The G2 threshold uses the combined gate totals.
