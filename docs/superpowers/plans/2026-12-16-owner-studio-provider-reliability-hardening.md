# Owner Studio Provider Reliability Hardening

**Status:** Approved — Option A, native execution. Task 1 complete. Tasks 2–5 pending.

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

## Task 3 — Accurate localized owner notice

Map durable failure categories to actionable localized messages for allowance, rate limit, authentication/configuration and generic provider failure. Keep account/ledger suspension distinct. Preserve saved work and retry controls without automatic retries. Add English, Hong Kong and Taiwan copy tests.

## Task 4 — Validated operator session controls

Replace hand-edited pause flags and alias moves with one restricted operator workflow. Treat the deployed candidate's accepted values accurately, fail closed on invalid configuration, verify the exact deployment/environment and remaining budget, enforce the approved active window, restore the pause and remove temporary deployments. Cover restoration when a provider or deployment step fails.

## Task 5 — Atomic per-session reservation cap

Add an application-enforced maximum for one approved turn/session inside the reservation transaction. The global 20-slot ledger remains intact. Cover concurrent turns, classifier retry, measured empty-stream fallback and exhausted-call refusal so the operator ceiling is enforced below the global budget.

## Verification and next gate

Run focused unit and PostgreSQL integration suites, TypeScript and ESLint after each task. Keep AI paused throughout implementation. Before any fresh live attempt, wait for the included Go allowance to recover or obtain separate approval for another paid path, reconcile slot 6, deploy only the verified hardening branch, and record a new bounded live approval. The two-owner wave stays gated.
