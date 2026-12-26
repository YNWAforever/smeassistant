# Release stabilization and the next four weeks

## Decision and dependency order

The release review found that the app needs the schema through 0032 while the inspected journal ended at 0029. The exact app-to-database binding still needs private operator confirmation. A successful build and green fixture CI can coexist with missing hosted tables. This is an observation from the review, not a permanent description of the environment. Recheck before any change. Treat the separate, older database branch as out of scope.

**Sequence** · Prepare REL-00 and complete verification first. The operator then owns the separate authorization, recovery, migration and post-check decision. REL-01 can be developed independently once REL-00 is verified. Product work waits for the [release gates](RUNBOOK.md). There is no authorization here for remote execution.

## REL-00 · Restore the schema contract and make failures observable

**Owner** · Codex prepares code and evidence. A reviewer evaluates the diff. A separate release owner controls any hosted work. Estimated 1–2 engineering days plus recovery rehearsal and review.

| Surface | Why this matters | Change and exit test |
|---|---|---|
| `lib/repositories/workspace-read.ts`, `lib/workspace/queries-pages.ts`, `lib/repositories/claims.ts`, location scan inputs | Home, Calendar, claim and profile reads require 0030 even with dispatch off. | Require the actual input and preference tables. Test a scheduled location in both markets. Never use fake empty results to hide an unavailable store. |
| `scripts/neon/migrations.ts`, `scripts/neon/release-0032.ts` | A highest ordinal cannot detect a damaged prefix. Partial manual runs collide on retry. | Require consecutive names, exact checksums, bounded lock waits, a single transaction and in-transaction verification. Preserve committed SQL. Test interruptions and exact replay. |
| `scripts/neon/release-contract.ts`, `scripts/neon/verify-migrations.ts`, `lib/db/schema/recheck.ts` | Drizzle declarations alone cannot establish the live contract. | Check 41 expected columns, 18 FKs, seven conflict keys, the pending index, RLS, grants and managed review functions and triggers. Verify deliberate drift fails. |
| `scripts/neon/readiness.ts`, `scripts/neon/preview-branch.ts`, `lib/operations/preview-databases.ts` | Similar names, aliases and partial history can produce misleading readiness. | Compare runtime and direct identities, canonical endpoints and full journals. Keep migration credentials away from app processes. Different endpoints alone do not prove branch isolation. |
| `lib/scan/notify-due-schedules.ts` and tests | A notice can succeed before its settlement fails. | Keep both inside one savepoint. Test failed settlement and failed recovery. No false counters, orphan notices or duplicate deliveries. |
| `app/api/workspaces/[workspaceId]/rescan-reminder/route.ts` and tests | An opaque 503 is hard to diagnose. | Preserve the generic response and emit only an allowlisted code and operation. Assert no request, identity or raw error reaches logs. |

**Exit criteria** · Clean patch application, targeted tests, full pinned CI on owned fixtures, native PostgreSQL verification and a redacted review summary. Identify any blocked items explicitly. Full release exit is separate from code completion.

## REL-01 · Make destination readiness a promotion requirement

**First new PR after the incident patch** · 2–3 days, high retention value, no schema change. Work in an independent reviewable change. Start with an offline fixture gate and do not grant PR jobs any deployment or database credentials.

1. Extend `tests/neon-readiness.test.ts` and `test/integration/neon-schema.integration.test.ts`. Require the expected branch in hosted release mode and compare the complete migration manifest. Test wrong branch, one-step lag, truncated history, changed checksum, runtime owner role, missing trigger and unsupported target.
2. Reuse `scripts/neon/readiness.ts` and `scripts/neon/release-contract.ts`. Add a minimal protected release-check entry point and a fixture-only job in `.github/workflows/ci.yml`. Specify the separate protected, manually invoked hosted job in `docs/operations/migration-readiness.md`. The hosted job requires independent review before activation.
3. Bind a short-lived success receipt to the approved commit, manifest digest, independently confirmed destination, result and check time. Invalidate it if any input changes, it expires or the intended SHA advances. Keep identifiers private and emit only categories to public logs.
4. Demonstrate on an isolated non-production project that an expired, mismatched or absent receipt blocks promotion, and that a valid receipt permits only the exact reviewed build. Confirm Vercel cannot independently auto-promote before calling the gate enforced. No workflow change here authorizes a settings change.

## Follow-up backlog

| Order and effort | Owner workflow and impact | Data needs and acceptance |
|---|---|---|
| Week 1 · OPS-02 · 1–2 days | The operator catches failed or delayed reminders before owners lose trust. High retention value. | Reuse 0031. Track failed, deferred and overdue work, even when dispatch returns HTTP 200. Test restart, duplicate ticks and one result per recipient. Keep external jobs disabled. |
| Week 2 · OWN-01 · 3–4 days | An owner selects one location, opts into a local reminder and chooses when to recheck. High recurring use. | Reuse 0030–0031 and current entitlements. Verify HK/TW dates, scope, stale revisions and opt-out. Reminder scheduling requires its own approval. |
| Week 3 · PROVE-01 · 3–4 days | Show one completed action, comparable before/after evidence and the next step in a shareable monthly view. High renewal value. | Reuse existing receipts and scans. No new table for the on-demand view. Compare the same location, metric, source and time frame. Do not treat clicks as bookings or missing evidence as zero. |
| Week 4 · AIP-01 · 2–3 days, optional | A merchant selects a verified fact and receives one localized editable draft. Medium upside at bounded cost. | Reuse version and approval records. Mock adapter only. No live MCP, external agent, workflow, message or spend. Test provenance, privacy, explicit approval and fallback. |

**Keep managed Google publishing closed.** Before a future pilot, test expired, disconnected, removed and stale target bindings, including a missing binding after location deletion. Confirm reconciliation of uncertain external effects. Any required extra invariant belongs in its own forward-only migration proposal.
