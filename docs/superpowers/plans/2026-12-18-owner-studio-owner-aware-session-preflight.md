# Owner-Aware Session Preflight Implementation Plan

**Goal:** Refuse an Owner Studio pilot approval before any deployment or pause change when its requested reservations exceed the approved workspace's remaining allowance.

**Architecture:** Extend the existing read-only operator view query to return the requested workspace's reservation count alongside the global budget status in one read-only snapshot. Make the session runner validate the deployed owner policy before mutation, report the owner allowance, and compare both global and owner counts before activating a temporary deployment. The reservation transaction remains the authoritative enforcement boundary.

**Tech Stack:** TypeScript, PostgreSQL, Vitest, Vercel CLI adapter, server-free operator scripts.

**Spec:** The approved Phase 3.1 scope from the 18 December product discussion: owner-aware preflight, session readiness and simulated recovery testing. No live AI, provider credit check, hosted mutation, invitation or publishing action is part of this plan.

## Global Constraints

- Keep AI, mail and scans paused during implementation and verification.
- Use the restricted `pilot_ops` views for the real preflight; never grant the operator reader base-table access.
- The global 20-slot cap, the per-owner ceiling and the per-session cap are enforced together by the reservation transaction. Preflight must not become a second balance.
- Fail closed on missing or malformed owner configuration, a workspace outside the approved cohort, unavailable owner usage, or changed activation accounting.
- Keep all simulated tests local and provider-free. Never print connection strings, provider keys, emails, workspace identifiers or raw ledger payloads in operator output.

## Review Focus

- A valid global budget with only two owner reservations remaining must refuse a three-reservation approval without writing a journal, changing a pause flag, creating a deployment or invoking a turn.
- Missing, malformed or stale owner policy metadata from an older adapter must block with an explicit reason rather than silently restoring the old global-only behavior.
- Owner usage changing between preflight and activation must restore the paused alias and retire the temporary deployment without starting a turn.
- A workspace outside the approved cohort, or a mismatch between the deployment budget and the approval budget, must refuse even when the global ledger says the reservation is available.
- Refused and simulated requests must leave the authoritative global and owner counts unchanged; only the existing ledger may count reservations.

## Task 1: Read a workspace's reservations from the restricted snapshot

**Files:**
- Modify: `lib/repositories/pilot-ai-ledger.ts`
- Test: `test/integration/pilot-ai-session-status.integration.test.ts`

**Interfaces:**
- Produce: `readPilotAiSessionBudgetFromOperatorViews(pool, bucketKey, workspaceId)` returning `{ count, startingCount, nextSlot, blocked, ownerReservations }`.
- Existing `readPilotAiStatusFromOperatorViews` keeps its current return shape.

- [x] Add a PostgreSQL integration test that reserves settled attempts for two workspaces and checks each workspace's count through the restricted reader, including a workspace with zero reservations.
- [x] Run the focused integration file to observe the missing export fail.
- [x] Reuse the existing single `REPEATABLE READ, READ ONLY` snapshot and history summarizer to return the requested workspace's count without exposing other identifiers.
- [x] Rerun the focused integration file and the existing operator status tests.

## Task 2: Enforce owner-aware planning and activation in the session runner

**Files:**
- Modify: `lib/operations/pilot-ai-session.ts`
- Modify: `lib/operations/pilot-ai-session-controls.ts`
- Test: `lib/operations/pilot-ai-session.test.ts`
- Test: `lib/operations/pilot-ai-session-controls.test.ts`

**Interfaces:**
- `getBudget(bucketKey, workspaceId)` returns `{ count, nextSlot, blocked, ownerReservations? }`.
- Produce explicit blocked reasons: `owner_configuration_invalid`, `workspace_not_allowed`, `owner_budget_unavailable`, `owner_allowance_insufficient`, `activation_owner_policy_changed`, `activation_owner_allowance_changed`.
- Successful plans and active events include secret-free owner count, allowance and remaining allowance.

- [x] Add failing unit tests for each owner-policy refusal and a valid dry run that exposes two remaining reservations for a six-reservation pilot after four uses.
- [x] Run the focused unit file and observe the intended failures.
- [x] Validate the deployed owner ceiling, approved workspace membership and matching budget ID before mutation; read global and owner counts together and refuse when the requested amount exceeds either allowance.
- [x] Revalidate owner policy and count at activation; on drift, use the existing restoration path and never invoke the turn.
- [x] Run the focused unit tests and controller adapter tests.

## Task 3: Wire the restricted reader and document the operator procedure

**Files:**
- Modify: `scripts/ops/pilot-ai-session.ts`
- Modify: `scripts/ops/pilot-ai-session.test.ts`
- Modify: `docs/operations/pilot-ai-session.md`

**Interfaces:**
- The real CLI supplies `readPilotAiSessionBudgetFromOperatorViews` and passes the approved workspace ID to the reader.

- [x] Add failing CLI tests for a dry run reporting the workspace's remaining reservations, an over-ceiling refusal with no journal or mutation, and simulated recovery after activation drift.
- [x] Wire the new reader and keep errors secret-free.
- [x] Update the runbook with the preflight result, refusal reasons, and the rule that approval size cannot exceed the workspace's remaining allowance.
- [x] Run the focused tests and type checking.

## Task 4: Verify and record

- [x] Run focused unit, CLI and integration tests plus lint and type checking for touched files.
- [x] Inspect the complete diff for accidental provider calls, hosted mutations or secret exposure.
- [x] Commit locally without pushing. Leave hosted Preview, production, invitations, publishing and ledgers untouched.
- [x] Record the actual evidence in the private pilot tracker, including that simulated recovery does not replace a separately approved live rehearsal.
