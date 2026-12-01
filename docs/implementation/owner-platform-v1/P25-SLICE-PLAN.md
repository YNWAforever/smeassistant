# P25 slice plan — operations at 1,000 owners

P25's precondition is G2, which needs the cohort. Until it lands, the work that can still be built honestly is the part G2 does not touch: the operational surface. At 1,000 owners the product is not a screen, it is whether a silent failure stays silent. This plan groups the remaining P25 work into three slices, each shippable on its own, with the decisions that gate them named rather than assumed.

## What already exists

| Piece | State | Verify |
|---|---|---|
| Run-health alerting (dead mail, exhausted retries, wedged outbox, open runs past the reaper) | Built, read-only, exits non-zero on attention | `ops:run-health --host --database`; seven unit tests; SQL proved on a migrated database |
| Allowance reconciliation (over-allowance rows, allowance drift against the contract) | Built, read-only, `--period` required | `ops:check-allowances --host --database --period`; seven unit tests; same integration proof |
| Partial index on open action runs | Added as migration `0031`; recorded in the catalog snapshot | `db:verify`; integration test asserts the index |
| Operator page for both checks | Written | `docs/operations/ops-checks.md` |
| One verdict over both checks | Built: `ops:status` composes the two checks, prints one line per finding and shares one exit-code contract | `scripts/ops/status.test.ts`, `lib/ops/exit-code.test.ts` |
| Contract/migration/UI drift | Existing guard | `lib/commercial/contract-migration-drift.test.ts` |
| Pagination and list indexes | Existing guard and tests | `neon-action-list-pagination.integration.test.ts`; migration `0015` |
| First-load budgets | Existing gate | `test:js-budget` |

What is missing is not another command. It is evidence at real volume, and one consolidated answer instead of several commands an operator must remember.

## Slice A — operational truth at volume (about one week)

Goal: an operator (or a scheduler) gets one verdict, and the query plans behind it are measured against 1,000 workspaces rather than reasoned about.

| Work | Acceptance | Days |
|---|---|---|
| A1. Seeded-volume plan review — **built** | A disposable database is seeded to 1,000 workspaces, 2,000 actions, 50,000 action runs, 20,000 outbox rows and 1,000 usage rows; `EXPLAIN (ANALYZE, BUFFERS)` is captured and bounded. Every query in the family is measured at that volume, including the weekly pickers (1.7 ms and 0.2 ms) and the owner-list page (0.2 ms through the keyset index) | 2 |
| A2. One consolidated status — **built** | `ops:status --host --database --period` runs the existing checks and prints one line per finding plus an overall exit code; no query is duplicated, it composes the modules that already exist | 1 |
| A3. Alert wiring note — **built** | The runbook gives the direct-invocation cron line, the exit-code table and the warning that the package-script wrapper normalises codes; wiring itself stays blocked on hosting | 0.5 |
| A4. Failure-path tests — **built** | Spawned-process tests assert exit 2 for a missing target, a mismatched URL and an invalid period; the exit-code mapping has its own unit test. Writing them exposed that the documented commands crashed on import, which is fixed | 1 |
| A5. Guard reliability — **part built** | A serial scan hit its 30-second deadline on 1 December. The guard now reads in batches of 16 with a 60-second test budget. It detected an inserted debugger statement at its exact line and completed a clean isolated scan in 365 ms. The full suite under load remains to verify | 1 |

Exit: A2 is the only command an operator needs, its exit code is trustworthy, and the plan review has either fixed a scan or explained it.

**Slice A status: delivered.** A1 through A4 have local verification. A5 now has a reproduced timeout and an isolated verification of the batched scan. What Slice A deliberately did not do: wire a scheduler (blocked on hosting) and seed the owner-list page at 100,000 actions rather than 2,000.

## Slice B — teams and scope under load

Goal: multi-location workspaces cannot cross scope even when requests race.

| Work | Acceptance | Days |
|---|---|---|
| B1. Pilot seat policy | Both tiers use the existing uncapped membership terms (`seats: null`) | 0.25 |
| B2. Seat enforcement (only if B1 sets a cap) | Invite acceptance refuses the row over the cap, atomically, with a test that runs N+1 concurrent accepts and sees exactly a cap-sized membership | 2 |
| B3. Scope under concurrency | Concurrent manager mutations scoped to one location cannot write another location's rows; the existing membership suite grows a race case | 2 |
| B4. Invite acceptance races | Two callbacks for the same verified user bind one membership. The second finds no pending invitation and the user retains their existing access | 1 |

**Pilot decision, 1 December 2026.** Lite and Growth retain the contract’s uncapped membership for the pilot. B2 applies if a future policy introduces a cap.

**Local concurrency evidence (B3 and B4).** The [assignment test](../../../test/integration/neon-bulk-action-updates.integration.test.ts) holds both location tasks until two manager transactions are waiting. Each manager updates one task, gets a scope denial on the other and leaves exactly one audit event. Replaying both requests adds zero events. The [membership test](../../../test/integration/neon-membership.integration.test.ts) runs two invitation-binding callbacks for the same verified user. One binds the pending invitation and the other returns no pending invitation. The accepted user keeps the invited role and location scope.

## Slice C — commercial completeness (1–2 weeks, gated by one policy)

Goal: refunds and comps are deliberate, not improvised during the first billing dispute.

| Work | Acceptance | Days |
|---|---|---|
| C1. Refund/comp policy | Written policy: when an owner is refunded, when an allowance is comped, who approves, and what the owner sees. **Nothing is coded before this exists.** | 0.5 |
| C2. Allowance comp path | A comp raises the period's allowance with an audit row naming the approver; a test proves the comp cannot exceed the policy ceiling | 2 |
| C3. Reconciliation report | One dated file per period: counted deliveries, allowances captured, comps applied, and the `ops:check-allowances` findings; reviewable without querying | 2 |

Exit: a dispute can be answered from one file, and every comp has an approver and a reason.

## Decisions this plan needs

| Decision | Blocks | Default if unanswered |
|---|---|---|
| Seat caps per tier | B2 | Leave uncapped and record it in the contract |
| Refund/comp policy | C2, C3 | Do not implement; keep reconciling only |
| Hosted target and mail credentials | P25.3 wiring, P23 mail | Blocked |
| G2 outcome, after the cohort | P25 start, P24 branch | Blocked |

## Order and boundaries

A first (it needs nobody), then B and C in whichever order the decisions arrive. None of these slices may add a dashboard, a new service or a cron in this repository: the checks are commands plus exit codes precisely so the hosted decision can wire them later without rework.

Definition of done for each slice: its acceptance rows have evidence in the launch record, its guards fail when broken, and the tree's full gate matrix is green on the slice's last change.
