# Release owner checklist · separate approval required

This is a decision checklist for the operator. Codex is assigned offline engineering only. Production identifiers, execution SQL, backup references and private evidence belong in the restricted release record.

## Before any hosted change

- [ ] Freeze unrelated promotions. Reverify the app alias, intended SHA, approved rollback build and current database. Compare server-reported project, branch, endpoint, database, primary status and runtime role through the exact deployed binding. Verify the independent direct operator connection. Stop on any uncertainty.
- [ ] Inspect the full `neon_migrations.journal` against immutable LF source bytes, in order, with names and SHA-256 digests. Confirm parent privileges, role separation, active transactions, lock waits, indexes, constraints, RLS and triggers. No automatic session termination or blanket grants.
- [ ] Confirm a fresh, recoverable snapshot or point in time with adequate retention. Record the exact recovery reference and expiry privately. Rehearse on a distinct restricted restore branch with real integrations disabled. Confirm existing data and the original ledger survive, verify both app candidates and allow time for review.
- [ ] Require clean pinned CI, release-owner approval and a low-contention window. Do not treat a matching database name as proof of branch identity. Never substitute a different database simply because it is available.

## Migration decision

| Observed state | Operator response |
|---|---|
| Exact 0029 with all new objects absent | After all gates, use the privately reviewed, target-pinned single transaction for 0030 → 0031 → 0032. Preserve source checksums, the migration lock and postcondition checks. |
| Exact 0032 and empty contract issue list | Do not reapply. Verify the application binding and affected user paths. |
| 0030 or 0031, mismatched digests, unexpected objects, newer history or drift | Stop. Compare catalog, journal and observed traffic in an isolated copy. Design a specific forward-only repair. Do not stamp history or alter a committed migration. |
| Connection lost or timeout | Verify whether the old session has finished. Check full journal and contract on a new connection before any retry. Treat unknown completion as unresolved. |

| Existing migration | Independent verification |
|---|---|
| `0030_recheck_preferences.sql` | Location inputs, reminder preferences, revision checks, keys, grants and row security. No fabricated opt-ins. |
| `0031_reminder_occurrences.sql` | Occurrences, recipient results, pending index and uniqueness for schedule/time and occurrence/recipient. |
| `0032_review_reply_bindings.sql` | Binding access restricted to runtime select/insert, approval and delivery guard functions, trigger signatures and events. Keep live publishing off. |

A failed transaction should preserve 0029 and the original data. Recheck before authorizing another attempt. Following a committed upgrade, preserve the additive schema. If the app regresses, use only a separately approved compatible app rollback. For suspected data loss, stop affected writes, isolate a restore copy, compare records and reconcile without losing intervening writes.

## After migration and after each separately approved release

- [ ] **0–5 minutes** · Confirm exact full journal, empty issue list, runtime readiness, grants, lock health and alias. Check a scheduled shop on Home and Calendar. A successful response with a workspace error fails the check.
- [ ] **5–30 minutes** · Check auth return, logout, two tenants, scoped manager denials, claims, immutable approvals, export, location changes, stale actor/revision and comparable proof using synthetic accounts in the approved test environment. Cover en, zh-HK and zh-TW. No live customer action.
- [ ] **30 minutes and 24 hours** · Compare 5xx, p95 latency, database waits, 503s and failed or deferred notifications against baseline. Investigate any new missing relation, column, permission or isolation error. Check real authorized read evidence. Silence alone does not prove recovery.
- [ ] **Stop** on wrong destination, tenant exposure, schema mismatch, unexplained external action or persistent regression. Keep dispatch, paid inference probes, real provider calls and publishing out of smoke tests. Record the named reviewer and a private decision before resuming feature releases.
