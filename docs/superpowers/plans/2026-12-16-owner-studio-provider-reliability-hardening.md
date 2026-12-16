# Owner Studio Provider Reliability Hardening

**Status:** Approved — Option A, native execution. Tasks 1–5 complete locally.

**Scope:** Local implementation and tests only. Keep hosted AI paused. No provider calls, Preview deployment, alias move, ledger edit or production change is authorized by this plan.

**Evidence:** The 16 December live Preview attempt reserved slot 6 and settled it `unknown` with reason `provider_http_error`. Vercel recorded a completed turn but no provider status. Neon returned no log records. The OpenCode console showed its included Go allowance exhausted until 21 December. The ledger is blocked at count 6 with one baseline. The legacy UAT run and Eldage draft remain untouched.

## Task 1 — Safe structured provider-failure diagnostics

- Extend pilot observations with allowlisted failure metadata: HTTP status, optional provider error code/type and existing validated provider request ID.
- Parse only those allowlisted fields from a bounded response body. Never persist or log the error message, response body, headers or owner content.
- Record diagnostics on both streaming and non-streaming pilot HTTP failures before returning `ai_accounting_pending`, without adding an automatic retry or changing settlement state.
- Persist optional diagnostics in `pilot.ai_settled` payloads while continuing to read existing version 1 rows that lack them.
- Verify hostile/oversized detail and messages are excluded, conflicting/idempotent settlement comparisons include diagnostics, and existing non-pilot logging/tests remain unchanged.

**Completed locally.** Added `providerError` to pilot observations and `provider_error` to version 1 settlement payloads. Streaming, budgeted non-streaming and direct non-streaming pilot HTTP failures now log and persist the allowlisted details before blocking. The non-pilot logging contract is preserved. Historical settlements without diagnostics remain readable.

Verification: 12 focused LLM/pilot files, 120 tests passed with zero retries. ESLint passed on all six changed TypeScript files. A focused TypeScript check passed for the changed files. Root `tsc` remains blocked by pre-existing malformed generated files in `.next/dev/types` dated before this work. No hosted state, database row, deployment or provider was touched.

## Task 2 — Audited reconciliation workflow

Design and implement a restricted operator path for unresolved pilot slots. Match an attempt ID, workspace, slot, provider identity and supported evidence. Append an audited resolution without changing reservation history or raw usage. Reject mismatches and duplicate conflicts. Cover zero-usage rejection only when provider evidence proves the request was refused before use.

**Completed locally.** Added the pinned-operator Ed25519 evidence verifier, a read-only-by-default `ops:pilot-ai-reconcile` command, and the transactional `PilotAiLedger.reconcile` append. Reconciliation accepts only provider usage exports or explicit provider rejection confirmations with exact reservation, workspace, OpenCode session, budget, model, request identity and known token matches. It appends `pilot.ai_reconciled`, preserves the original `pilot.ai_settled` row, marks exact replays as `already_reconciled`, and records a hold for conflicting or reused signed evidence.

Verification: new verifier, ledger-history and CLI suites plus existing recovery, baseline and pilot-attribution regression files passed **76 tests across 8 files**. A dedicated PostgreSQL integration file passed **3 tests** against its owned disposable container, covering dry run, apply, raw preservation, replay, pending rejection, unauthorized operator, mismatched attempt and cross-budget evidence reuse. Focused ESLint and focused TypeScript passed. The operator instructions are in `docs/operations/pilot-ai-reconciliation.md`.

## Task 3 — Accurate localized owner notice

Map durable failure categories to actionable localized messages for allowance, rate limit, authentication/configuration and generic provider failure. Keep account/ledger suspension distinct. Preserve saved work and retry controls without automatic retries. Add English, Hong Kong and Taiwan copy tests.

**Completed locally.** Added the pure `classifyPilotAiFailure` mapping from allowlisted provider status/code/type to `allowance_exhausted`, `rate_limited`, `configuration` or `provider_unavailable`. Pilot transport outcomes carry that category without exposing provider messages. The ordinary Studio orchestrator persists category-specific warning codes and localized notices: `ai_allowance_exhausted`, `ai_rate_limited`, `ai_configuration` and the existing generic `ai_unavailable`. `ai_accounting_pending` remains the separate ledger/accounting suspension message.

English, zh-HK and zh-TW notices now explain allowance, throttling, configuration and temporary provider failures. Transient generic/rate-limit warnings expose a manual localized Retry control, while allowance, configuration and accounting warnings do not. Manual retry resends the preceding ordinary prompt without automatic retries and preserves any separate unsent composer draft. Read-only conversations expose no retry action.

Verification: focused Task 3 run passed **264 tests across 7 files**. Broader Studio, component and LLM regression run passed **730 tests across 46 files** with zero retries. Focused production TypeScript and ESLint passed. No provider inference, hosted database change, deployment or push occurred.

## Task 4 — Validated operator session controls

Replace hand-edited pause flags and alias moves with one restricted operator workflow. Treat the deployed candidate's accepted values accurately, fail closed on invalid configuration, verify the exact deployment/environment and remaining budget, enforce the approved active window, restore the pause and remove temporary deployments. Cover restoration when a provider or deployment step fails.

**Completed locally.** Added the restricted `pilot-ai-session` operator command, domain lifecycle, Vercel Preview adapter, atomic private journal store and documentation. The approval and recovery journal bind the operator code, workspace, location, exact commit, branch, project, team, source deployment, alias and budget. A dry run verifies pause controls, source `READY` Preview identity, SSO protection, current alias target, ledger readiness and reservations remaining without writing.

Task 4 initially kept `supportsAtomicReservationCap: false` while the reservation transaction could not enforce the per-session ceiling. Task 5 below adds that atomic limit and turns the real adapter's capability on.

When enabled, the workflow writes `prepared` to an exclusive private journal outside Git before unpausing, uses only `true` and the accepted empty off value, creates a fresh tagged Preview Git deployment from the exact commit with current branch controls, verifies its exact project/commit/branch/session metadata, enforces the 20-minute window with a 90-second restoration reserve, rechecks controls and ledger before the operator turn, and restores on every exit path. The adapter executes Vercel through Node with `shell: false`, preserves empty arguments, leaves stdin closed, and bounds command and SSO probe timeouts while exposing only fixed error codes.

Restoration works after expiry without invoking a turn. It retries pause and alias repair, validates source and temporary deployment identity before deletion, discovers deployments by the `pilotSessionId` metadata marker (covering a crash between creation and journal update), retries removal, probes temporary URLs for `404`/`410`, and re-lists to prove none remain. Failed recovery writes `restore_failed` with the exact deployment list for an idempotent rerun. `readPilotAiStatus` now uses a `REPEATABLE READ, READ ONLY` snapshot without row locks so the operator database role needs only `SELECT` plus two SELECT-only RLS policies. The provisioning and recovery procedure is in `docs/operations/pilot-ai-session.md`.

Verification: **125 tests across 10 files passed** with zero retries (Task 4 lifecycle/adapter/store/CLI files plus the existing ledger, recovery, attribution, budget and command suites). Focused ESLint passed on all changed TypeScript files. Focused production TypeScript passed for all Task 4 files; root `tsc --noEmit` remains blocked only by the pre-existing malformed `.next/dev/types/routes.d.ts` and `validator.ts` before this work. `git diff --check` passed. The new disposable PostgreSQL integration file passed **2 assertions** using a SELECT-only RLS role (clean snapshot, missing budget, and held-ledger fail-closed); its host Vitest process exited after the assertions because the pre-existing Docker harness's 30-second `docker rm -f` teardown timed out on this Windows host, and the recent fixture containers were confirmed removed from `docker ps -a`. No hosted mutation, deployment, alias move, database change, provider request or inference occurred.

## Task 5 — Atomic per-session reservation cap

Add an application-enforced maximum for one approved turn/session inside the reservation transaction. The global 20-slot ledger remains intact. Cover concurrent turns, classifier retry, measured empty-stream fallback and exhausted-call refusal so the operator ceiling is enforced below the global budget.

**Completed locally.** Strict Preview policy now requires `STUDIO_PREVIEW_AI_SESSION_ID` (UUID) and `STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS` (1–3). Each reservation stores `pilot_session_id`, and `PilotAiLedger.reserve` counts existing reservations for that approved session under the same `FOR UPDATE` budget-row lock before incrementing the global 20-slot counter. Reaching the approved cap returns `ai_budget_reached` before dispatch. Historical reservations without `pilot_session_id` remain readable and continue to count only against the global budget.

The validated operator adapter now updates and reads back both Preview branch variables before unpausing, verifies them at activation, and sets `supportsAtomicReservationCap: true`. It creates a fresh Preview Git deployment for the exact source repo/commit so current branch session controls are applied instead of inheriting the original paused settings through Vercel's redeploy operation. The approval's `maxAdditionalReservations` is therefore the exact runtime ceiling for the journal session. `docs/operations/pilot-ai-session.md`, `.env.example` and `docs/integration/DEPLOY.md` document the branch variables and one-session lifecycle.

Verification: focused policy, ledger, LLM, orchestrator and operator-control tests passed **172 tests across 8 files**. The broader pilot operator and command regression passed **207 tests across 12 files**, and workspace attempt/run/live-assistant regressions passed **294 tests across 3 files**. The owned disposable PostgreSQL ledger suite passed **5 tests**, including three batches of eight concurrent cross-turn reserve attempts, four refused attempts at the session ceiling with global capacity remaining, the classifier-retry ceiling (two classifier reservations plus answer), measured empty-stream fallback count, a fresh approved session still able to reserve, and unchanged global 20-slot refusal. Related disposable PostgreSQL suites (transport attribution, recovery, campaign transactions and read-only status) passed **60 tests across 4 files**. Focused ESLint and focused production TypeScript passed for all Task 5 files; repository-wide `tsc --noEmit` still reports only the pre-existing malformed `.next/dev/types/routes.d.ts` and `validator.ts` generated files. No hosted environment variable, deployment, alias, database row, provider key or inference was changed.

## Verification and next gate

Run focused unit and PostgreSQL integration suites, TypeScript and ESLint after each task. Keep AI paused throughout implementation. Before any fresh live attempt, wait for the included Go allowance to recover or obtain separate approval for another paid path, reconcile slot 6, deploy only the verified hardening branch, and record a new bounded live approval. The two-owner wave stays gated.
