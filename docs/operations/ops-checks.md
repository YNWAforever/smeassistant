# Operations checks for the owner pilot

Two read-only commands give an operator, or a scheduler, a yes-or-no answer about the failures nobody notices by reading a page. Both exit `0` when clear, `1` when something needs attention, and `2` when they could not run, so an alert can be wired to the exit code. Neither writes.

Both take `--host` and `--database`, and refuse a `DATABASE_URL` that points elsewhere. Nothing is queried when the target does not match.

## One command

```text
corepack pnpm ops:status --host <db-host> --database <db-name> --period YYYY-MM
```

Runs both checks below and prints one line per finding with an overall verdict: `0` clear, `1` attention, `2` could not run. The individual commands remain for isolating a finding, and both share the same exit-code contract.

## Run health

```text
corepack pnpm ops:run-health --host <db-host> --database <db-name>
```

Reports four silent failures:

| Finding | Meaning | First move |
|---|---|---|
| Dead mail | A row will never be sent; the oldest age and first error are printed | Read the error, fix the address or allowlist, then decide whether to re-queue by hand |
| Retrying past budget | A row has used its attempt allowance and will turn dead | Check the provider status before the next attempt |
| Wedged outbox | Nothing has moved in over 24 hours | Confirm the sender runs; a paused sender is expected to hold rows |
| Open runs past the reaper | An action run outlived the three-minute threshold | Check whether the reaper runs; a killed run should already be reaped |

## Allowance reconciliation

```text
corepack pnpm ops:check-allowances --host <db-host> --database <db-name> --period YYYY-MM
```

`--period` is required so a timezone cannot quietly choose the month. It flags two drifts:

- an owner recorded with more approved deliveries than the plan allows (the worst one is printed with its tier and count);
- a usage row whose captured allowance no longer matches the contract, including a lite row that stored unlimited.

Neither finding changes data. They tell you whether to correct a row or to look at the billing path that wrote it.

## Wiring an alert (not wired yet)

Nothing schedules these commands today. When hosting is authorised, point a cron or a scheduler at the **direct** invocation, because the package-script wrapper normalises non-zero codes to 1 and would collapse "attention" and "could not run":

```text
0 1 * * *  cd <checkout> && DATABASE_URL=... node --import tsx scripts/ops/status.ts \
             --host <db-host> --database <db-name> --period $(date -u +%Y-%m) >> status.log 2>&1
```

| Exit | Meaning | What to do |
|---|---|---|
| 0 | Clear | Nothing |
| 1 | Attention | Read the printed findings; page a human if dead mail or over-allowance rows are present |
| 2 | Could not judge | Treat as an outage of the check itself, not as clean: wrong target, bad period, or a query failure |

Run it once by hand after every hosted migration: a renamed column would otherwise turn the alert into a silent exit 2.

## What these are not

They are not hosted wiring: no scheduler runs them yet, and that belongs to the release work with its own credentials. They are also not a substitute for the weekly [outbox check](check-weekly-task-mail.sql) and the [pilot report](../ux/owner-weekly-pilot.md#enroll-owners-and-read-the-decision-report), which answer different questions.
