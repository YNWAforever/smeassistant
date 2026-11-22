# Phase 21 — Weekly owner task email and pilot round-trip measurement

**Status:** built, flag-closed, not deployed. No mail has been sent and no hosted action was taken.

## Outcome

The pilot's repeat decision is now runnable:

1. A member can opt in, in their own language, to **one task for the week** and withdraw at any time.
2. A weekly pass enqueues **at most one email per owner per ISO week**, only when a real open task exists, across all that owner's shops, and only during the Monday 09:00 hour in `Asia/Hong_Kong`.
3. The pilot's email arm is recorded once (`weekly_email`, `control`, `not_run`), frozen against re-import, and honoured by the sender as `experiment_control`.
4. `report:pilot` now compares arms by original assignment and reports the photo round trip (upload → rights approved → photo-backed caption run → delivery).

Mail remains closed in every environment: the sender needs `APPLICATION_MAIL_APPROVED` to equal the new template version **and** the provider variables, and the weekly pass needs `WEEKLY_TASK_MAIL_ENABLED=1`. Neither is set.

## What changed

### Schema — `neon/migrations/0029_pilot_weekly_email.sql`

- `mail_outbox`: `job_id` nullable (a weekly email has no scan job); new `dedupe_key`, `expires_at`; `kind` gains `weekly_task`; `hold_reason` gains `experiment_control`; three shape checks pin "weekly rows have no job and must name a week and an expiry"; partial unique index `mail_outbox_weekly_owner_week_key (user_id, kind, dedupe_key) WHERE kind='weekly_task'`.
- `workspace_members`: `mail_weekly_task boolean NOT NULL DEFAULT false`.
- `owner_pilot_enrollments`: `email_arm text NOT NULL DEFAULT 'not_run'` with an allowlist check and `(cohort, email_arm)` index.
- `lib/db/schema/business.ts` and `pilot.ts` mirror it; `scripts/neon/catalog.ts` excludes the four intentionally-changed legacy columns/constraints from the legacy mirror and re-asserts them exactly, including the three new checks and the arm check.

### Mail pipeline

- `lib/mail/decide.ts`: `ScanMailKind`, `MailKindRules` (workspace toggle, member column, whether a scan job is required), `experiment_control` in the hold vocabulary, and the control-arm decision after the member's own opt-out.
- `lib/repositories/mail-outbox.ts`: rules-driven columns, job-less weekly recipients via a shared `readMemberFacts`, arm-aware facts for the weekly kind only, `ON CONFLICT DO NOTHING` (no target) so the per-owner-per-week index also dedupes, and weekly switch read/write.
- `lib/mail/weekly-schedule.ts`: ISO week label, week-end expiry and the Monday 09:00 window, all in the report timezone (+08:00, no DST).
- `lib/mail/enqueue-weekly-task.ts`: one deterministic row per owner and week; enqueues nothing when there is no task; stores ineligible members `held` with their reason.
- `lib/mail/send-weekly-tasks.ts`: the weekly pass — flag gate, window gate, one row per owner, per-owner failure isolation, and `WEEKLY_TASK_MAIL_BATCH` (default 200, capped at 1000) so a larger cohort raises the batch instead of needing a second scheduler. It also accepts the cron tick's shared `ExecutionBudget`: with under a second left it stops between owners and reports `deferred`, so a large batch can never starve the mail-delivery step in the same request. The summary separates `enqueued` from `held`.
- `lib/repositories/weekly-tasks.ts`: who opted in, and the single task an email may name (open action, in scope, not already delivered, prefers `recommended`, excludes demo/internal workspaces).
- `lib/mail/templates.ts` + `deliver.ts`: weekly copy in en/zh-HK/zh-TW ("one task this week", footer states that a week with no task sends nothing and how to stop), payload branch, and expiry from `expires_at`.
- `lib/mail/availability.ts`: `MAIL_TEMPLATES_VERSION` is now `2026-11-mail-v3`, so the previous approval value closes the sender.
- `app/api/cron/dispatch/route.ts`: the weekly pass runs before delivery inside the existing shared budget; its own failure never fails the other steps.

### Owner-facing

- `components/workspace/notifications-client.tsx` and `notifications-view.tsx`: a third "My emails" switch with two honest notes — when it will not send, and that a pilot participant may be assigned to a no-email group.
- `app/api/workspaces/[workspaceId]/my-mail-preferences/route.ts`: accepts and validates `weeklyTask`; unknown keys still 400.
- `.env.example`: `WEEKLY_TASK_MAIL_ENABLED` and the new approval version.
- `docs/ux/owner-weekly-pilot.md`: prerequisites replaced with the built behaviour and the enabling steps.

### Reporting

- `scripts/report/pilot-queries.ts`: `email_arm` on each owner, an **Email arm** dimension, `photoRoundTrip` counts (uploaded, rights approved, used in a caption, then delivered), an `emailExperiment` block read from `mail_outbox` (owners, opted-in, sent, held per arm), and two new limitations.
- `scripts/report/pilot-format.ts`: a PHOTO ROUND TRIP section.
- `scripts/report/pilot-enroll.ts`: optional `email_arm`, defaults to `not_run`, rejected when unknown, assignable after enrolment and frozen afterwards.

## Decisions

- **One outbox, no second queue.** The weekly email reuses the existing lease, retry, unsubscribe, allowlist and ledger machinery, so there is still one scheduler and one cancellation path.
- **No workspace gate for the weekly kind.** It is the member's own choice, unlike rescan/regression mail.
- **No empty-week email**, and a row dies with its week.
- **Control arm holds, never silently drops**, and the settings copy tells the member before they consent that they may be assigned to the no-email group.
- **Opens and clicks are not collected.** Only sends, holds and delivered work are compared; the report says so rather than implying engagement data exists.

## Verification

| Command | Result |
|---|---|
| `corepack pnpm db:verify` | **passed** — `0029_pilot_weekly_email.sql` applied, replay `[]`, 52 tables, 611 columns, 305 constraints, 147 indexes, 0 seeded rows |
| `corepack pnpm db:missing-columns-sql` | **regenerated** `docs/operations/check-missing-columns.sql` after the schema change; its parity test passes 3/3 |
| `corepack pnpm exec tsc --noEmit` | **passed** |
| `corepack pnpm exec eslint .` (whole repo) | **0 errors**, 14 pre-existing warnings in vendored `packages/` and scripts; none in a Phase 21 file |
| `corepack pnpm test:secret-boundary` | **passed** across 112 public artifacts |
| `corepack pnpm test:no-self-service-claim` | **passed** — `OWNER_SELF_SERVICE_CLAIM` remains unset |
| `corepack pnpm test:no-supabase` | **passed** — only the approved pinned transitive library remains |
| `corepack pnpm db:types` | **regenerated** `lib/db/database.types.ts`; it also picked up the two 0028 pilot tables, which had never been added to the generated types |
| `corepack pnpm build` | **passed** — full App Router build, all routes compiled |
| `corepack pnpm test:js-budget` | **passed** — no route over its limit (largest 218/240 KB) |
| `corepack pnpm exec vitest run tests/value-report-pilot.test.ts lib/mail` | **passed** — 17 files, 210 tests |
| `corepack pnpm exec vitest run lib/mail app/api/cron/dispatch/route.test.ts lib/repositories` | **passed** — 28 files, 307 tests |
| `corepack pnpm test` (the repository's own gate) | **passed** — main pass 597 files / 7,339 tests, the isolated media-decoder pass 62 tests, and the four workspace packages 525 tests (region 23, scoring 183, contracts 20, scan-engine 299): **7,926 tests**. A bare `vitest run` is not this gate: the script deliberately isolates `lib/evidence/safe-media.test.ts`, whose native-decoder bounds fail when it shares a pass with the rest of the suite. |
| `corepack pnpm test:integration` (all 66 files) | **passed** — 688 tests on owned PostgreSQL, including the weekly-mail file and the report's arm/photo case |
| `vitest --config vitest.integration.config.ts test/integration/neon-mail-weekly.integration.test.ts` | **passed, 8/8 on owned PostgreSQL** — weekly row with null job accepted while a scan row without one is rejected (`23514`); one row per owner across two shops; claim carries week and expiry; a past-week row finishes `expired`; control arm holds the weekly kind only; the approved email carries the task link and `List-Unsubscribe`; the real task picker names an open action and stays silent when none exists; market-language fallback |
| `corepack pnpm e2e:acceptance pilot-shop-weekly-email.spec.ts` | **passed (2.4m)** — the pilot restaurant (錦汶館, food industry, zh-HK): the owner turns the weekly switch on, the note about a possible no-email group is on screen, the preference is read back from the database and survives a reload, **no weekly row is enqueued while the pass is off**, the food-shop Create screen puts menu translation third, and the photo tool opens the Chinese portal with the upload link returning to the right branch |
| `vitest --config vitest.integration.config.ts test/integration/owner-pilot-report.integration.test.ts` | **passed, 8/8** — the new case reads `email_arm`, `assets`, `action_runs` and two real `mail_outbox` rows, and gets `photoRoundTrip { uploaded: 1, rightsApproved: 1, captionWithPhoto: 1, captionThenDelivery: 1 }` plus `emailExperiment [{ control: 1 sent }, { weekly_email: 1 held }]` |
| New tests | `lib/mail/weekly-schedule.test.ts` (13), `lib/mail/enqueue-weekly-task.test.ts` (9), `lib/mail/send-weekly-tasks.test.ts` (10), `test/integration/neon-mail-weekly.integration.test.ts` (8), plus arm/round-trip cases in both report test files and the verifier's Phase 21 catalog cases |

Operator staging, verification queries and rollback: **[weekly task email runbook](../../operations/weekly-task-email.md)**.

Not run in this phase: any live send, any hosted migration, any deployment. `corepack pnpm launch:check` needs an `--origin` for a hosted target, so it stays unrun until there is one.

## Integration gates repaired

The full integration suite was red before this phase's own tests were added, because the pilot branch's `0028_owner_pilot_cohort.sql` landed without updating the gates that pin the migration tail and the catalog totals. Phase 21 surfaced them while checking its own change; each is a stale expectation, not a behaviour change:

| File | Fix |
|---|---|
| `neon-schema.integration.test.ts` | migration tail, journal total 24→26, catalog totals (tables 54 in the Drizzle mirror, `verifyCatalog` 52/611/305/147/19/35), and the Drizzle-vs-oracle loop now compares the two deliberately changed retained tables on their own instead of against the pre-0029 oracle |
| `neon-catalog.integration.test.ts` | retained function count 34→35 |
| `neon-brand-revisions`, `neon-brand-profile-capture`, `neon-publish-reply` | migration tail now includes 0028 and 0029 |
| `rollout-apply-0022.integration.test.ts` | the runner now applies 0023, 0024, 0028, 0029; journal total 26 |
| `neon-failures.integration.test.ts`, `neon-mail-outbox.integration.test.ts` | held-reason and member-switch records now carry `experiment_control` / `weeklyTask` |
| `scripts/neon/readiness.ts` | **real rule gap**: readiness demanded full DML on every declared table, but `owner_pilot_actor_evidence` is intentionally SELECT-only for the runtime (written by its SECURITY DEFINER trigger). Readiness now requires exactly SELECT there and rejects any write grant, with a new integration case proving it |
| `lib/db/database.types.ts` | regenerated; the two 0028 pilot tables had never been added to the generated row/insert types |

## Known limits and open items

- The photo round trip is counted from `assets` and `action_runs`, so it can see an upload, a rights approval and a photo-backed caption run — but not the Fimmick generation itself, which stays outside Kinnso.
- The full unit gate is timing-sensitive on a loaded machine: three consecutive `corepack pnpm test` runs on this workstation produced three *different* sets of failures — always in files unrelated to Phase 21, each passing in isolation, with 28 unrelated containers running and ~2.3 GB of 31.7 GB RAM free. Re-running the same main pass with `--testTimeout=25000` passed all 597 files / 7,340 tests, which identifies the cause as the default per-test timeout under memory pressure rather than a regression. Treat a rotating set of timeout failures as environmental; treat the same file failing repeatedly as real.
- The weekly pass enqueues for opted-in owners only; an owner who never opens Settings receives nothing. That is intentional, and it means adoption of the switch needs its own measurement.
- One tick considers at most `WEEKLY_TASK_MAIL_BATCH` owners (default 200, max 1000). The Monday window holds about twelve ticks, so the default already covers ~2,400 owners an hour; a larger cohort raises the value rather than needing a second scheduler.
- The poster designer and the Fimmick API execution remain blocked outside this phase, as recorded in `docs/ux/pocket-agents-n8n.md`.

## Appendix — exact verification figures

Recorded from the runs described above, not rounded or estimated.

| Observation | Value |
|---|---|
| `db:verify` applied tail | `… "0028_owner_pilot_cohort.sql", "0029_pilot_weekly_email.sql"` |
| `db:verify` replay | `[]` |
| `db:verify` catalog | `tables 52, columns 611, constraints 305, notNullConstraints 0, indexes 147, triggers 19, functions 35, seededRows 0` |
| `corepack pnpm test` (passing run) | main `597 files / 7,339 tests`; isolated media decoder `1 file / 62 tests`; packages `region 23, scoring 183, contracts 20, scan-engine 299` |
| `pnpm test` under load, timeout-adjusted | `597 files / 7,340 tests` passed with `--testTimeout=25000` |
| `pnpm test:integration` | `66 files / 688 tests`, duration `405.27s` |
| `neon-mail-weekly` alone | `8 tests`, 5.7s |
| `owner-pilot-report` alone | `8 tests`, 10.2s |
| `pnpm build` | exit 0, full route manifest rendered |
| `pnpm test:js-budget` | largest route `218 / 240 KB` |
| `pnpm test:secret-boundary` | `112 public artifacts` |
| `eslint .` | `0 errors`, `14 warnings` (vendored `packages/` and scripts only) |
