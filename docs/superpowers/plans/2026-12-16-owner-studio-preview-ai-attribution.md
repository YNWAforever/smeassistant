# Owner Studio Pilot AI Attribution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ensure both practice shops cannot dispatch another Preview AI request until the previous pilot request has a durable provider identity and a reliable usage settlement.

**Architecture:** Route every Preview model transport through one atomic admission and settlement ledger built on the existing `rate_limit_buckets` row and internal `audit_events` records. Bind each request to a server-authoritative Studio or campaign scope and require strict provider evidence before an automatic retry, fallback, correction or answer can spend another slot. Keep owner-facing saved work available and pause only AI drafting when accounting is unresolved.

**Tech Stack:** Next.js 16 route handlers, TypeScript, PostgreSQL/Neon, Vitest, Playwright, and Vercel Preview environment metadata.

**Spec:** `docs/superpowers/specs/2026-12-16-owner-studio-preview-ai-attribution-design.md`

## Global Constraints

- Keep the existing non-renewing pilot allowance of **US$1**, **20 attempts**, and **US$0.05 per attempt**. Preserve the existing `studio-preview-ai:<budget-id>` counter. Never reset or enlarge it.
- Activate strict pilot checks only in Vercel Preview when the branch is `codex/studio-reliability-pilot` or `STUDIO_PREVIEW_AI_BUDGET_ID` is present. A mismatched branch, malformed controls, paused generation, invalid scope, unexpected endpoint or model, or expired deadline prevents dispatch.
- Accept pilot spend only from authenticated Studio turns, their assistant drafts, and guided campaign generations or corrections in the server-validated workspace allowlist. Do not let the model health probe, unscoped callers or client-supplied workspace identifiers spend the allowance.
- Lock one counter row for each reserve or settle operation. Never hold a database transaction open across provider network work. Commit the reservation before fetch and the settlement after provider evidence.
- A second provider request is allowed only after the previous attempt has a valid provider request identity and complete usage, or is proven never dispatched and recorded as a local zero reservation. Missing identity, missing or malformed counts, an ambiguous error, interruption, conflicting evidence or an unconfirmed write blocks both pilot shops. Never infer zero usage from an error.
- Keep production and non-pilot Preview behavior unchanged. Use no new database migration, no new owner task, no external data source, no integration, no publishing, no live inference and no hosted change as part of local implementation.
- Keep follow-through off and its migration out of any later release patch. Keep the legacy UAT run quarantined and Eldage unconfirmed.
- Prompt text, answers, customer details, credentials and raw provider errors never enter the ledger or normal logs. Store only closed codes, identifiers, timestamps, validated provider references and token counts.

## Review Focus

1. **Valid text without usable attribution.** A provider returns answer text but omits the request identity or token counts. The owner sees the draft is not approved and no automatic retry, fallback or next request is sent. Owning task: Task 3 and Task 5.
2. **Unresolved evidence across shops or processes.** A pending, unknown, malformed, duplicate or conflicting settlement must stop the next request from the other practice shop or after a process restart. Owning task: Task 2 and Task 3.
3. **Concurrent spending against one allowance.** Two tabs or shops race for the last slot. Only one reservation may commit, no request may exceed slot 20, and an existing rehearsal count must remain intact. Owning task: Task 2.
4. **Action-backed attempts and retries.** A Studio draft or guided campaign must keep its existing action-run accounting while also matching the exact pilot attempt. A duplicate reservation or a retry before settlement must be impossible. Owning task: Task 5.
5. **Deployment and scope bypass.** A wrong branch, malformed allowlist, paused flag, health probe or client-forged workspace cannot call the provider through the pilot. Production and unrelated Preview paths remain as they were. Owning task: Task 1 and Task 3.

## File Map

- `lib/studio/pilot-ai.ts` defines pure policy, scope validation, budget digest, idempotency keys and closed observation types.
- `lib/repositories/pilot-ai-ledger.ts` performs the locked reserve, settle, status and baseline operations over `rate_limit_buckets` and `audit_events`.
- `lib/studio/pilot-ai-evidence.ts` parses strict non-streaming and streaming provider evidence without adding content to records.
- `lib/budgets/preview-ai.ts` becomes the narrow adapter from the LLM transport to the policy and ledger.
- `lib/llm.ts` admits and settles each physical Preview attempt at the transport boundary.
- `app/api/studio/_shared/studio-turn.ts`, `app/api/studio/conversations/[conversationId]/messages/route.ts`, `lib/studio/orchestrator.ts`, `lib/assistant/live.ts`, `lib/workspace/runs.ts` and `lib/workspace/provider-attempt.ts` provide authoritative scopes and stop unsafe retries or continuations.
- `lib/studio/types.ts`, `lib/studio/errors.ts`, `lib/studio/copy.ts`, `lib/copy-studio-campaign.ts`, `components/studio/use-campaign-submission.ts` and `lib/repositories/studio-campaign-state.ts` carry the non-retryable notice and saved-work behavior.
- `scripts/ops/pilot-ai-baseline.ts`, `docs/operations/smeassistant-pilot-provisioning.md` and `docs/integration/DEPLOY.md` document the paused operator baseline, verification and release isolation.
- Tests live beside focused units and in `test/integration/neon-pilot-ai-ledger.integration.test.ts` and `test/integration/studio-pilot-ai.integration.test.ts`.

## Verification Command Note

Use `npm exec vitest run ...` as the repository command. On this Windows host, if Corepack or the pnpm shim cannot start, use the already cached Node 24 binary at `C:\Users\laich\AppData\Local\npm-cache\_npx\17533ff5f2b7389f\node_modules\node\bin\node.exe` followed by `node_modules/vitest/vitest.mjs`. Do not add a new package or change the project test configuration.

---

### Task 1: Define pilot admission policy and request scope

**Files:**
- Create: `lib/studio/pilot-ai.ts`
- Create: `lib/studio/pilot-ai.test.ts`

**Interfaces:**
- Consumes: no application module. This file is server-only and uses `node:crypto` for the budget digest.
- Produces: `PILOT_AI_BRANCH`, `PILOT_AI_MODEL`, `PILOT_AI_BASE_URL`, `PILOT_AI_MAX_ATTEMPTS`, `resolvePilotAiPolicy(env)`, `validatePilotAiScope(value)`, `pilotAiBucketKey(budgetId)`, `pilotAiBudgetDigest(bucketKey)`, `pilotAiIdempotencyKey(digest, kind, slot?)`, and the exported types in the code below.

- [ ] **Step 1: Write failing contract tests**

In `lib/studio/pilot-ai.test.ts`, assert the exact policy values and scope rules:

```ts
expect(resolvePilotAiPolicy({ VERCEL_ENV: "production" })).toEqual({ state: "inactive" });
expect(resolvePilotAiPolicy({
  VERCEL_ENV: "preview",
  VERCEL_GIT_COMMIT_REF: "codex/studio-reliability-pilot",
  STUDIO_PREVIEW_AI_BUDGET_ID: "clean-pilot",
  STUDIO_CAMPAIGN_WORKSPACE_IDS: "11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222",
  OPENCODE_API_KEY: "test-key",
  LLM_BASE_URL: "https://opencode.ai/inference/go/v1",
  LLM_MODEL: "deepseek-v4.1-flash",
})).toEqual({ state: "active", bucketKey: "studio-preview-ai:clean-pilot", budgetDigest: expect.any(String), allowedWorkspaceIds: ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"] });
expect(resolvePilotAiPolicy({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "codex/studio-reliability-pilot", STUDIO_PREVIEW_AI_BUDGET_ID: "clean-pilot", STUDIO_CAMPAIGN_WORKSPACE_IDS: "11111111-1111-4111-8111-111111111111,bad", OPENCODE_API_KEY: "test-key" })).toEqual({ state: "blocked", reason: "pilot_cohort_invalid" });
expect(validatePilotAiScope({ workspaceId: "11111111-1111-4111-8111-111111111111", actorId: "33333333-3333-4333-8333-333333333333", purpose: "studio_classify", providerSessionId: "44444444-4444-4444-8444-444444444444" })).toBe(true);
expect(validatePilotAiScope({ workspaceId: "not-a-uuid", actorId: "33333333-3333-4333-8333-333333333333", purpose: "studio_classify", providerSessionId: "44444444-4444-4444-8444-444444444444" })).toBe(false);
expect(pilotAiBucketKey("clean-pilot")).toBe("studio-preview-ai:clean-pilot");
expect(pilotAiIdempotencyKey(pilotAiBudgetDigest("studio-preview-ai:clean-pilot"), "reserved", 16)).toContain(":slot:16:reserved");
```

Add cases for the strict trigger: a Preview on the branch with no budget is `pilot_budget_invalid`, a Preview with a budget on the wrong branch is `pilot_branch_mismatch`, an invalid provider endpoint or model is `pilot_provider_invalid`, and a Preview with neither trigger is inactive.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm exec vitest run lib/studio/pilot-ai.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the module**

Use these exported types. The existing budget-id validation rule in `lib/budgets/preview-ai.ts` is reused for the new helper. The allowed workspace list is valid only when every trimmed entry is a UUID and the list is nonempty.

```ts
export const PILOT_AI_BRANCH = "codex/studio-reliability-pilot" as const;
export const PILOT_AI_MODEL = "deepseek-v4.1-flash" as const;
export const PILOT_AI_BASE_URL = "https://opencode.ai/inference/go/v1" as const;
export const PILOT_AI_MAX_ATTEMPTS = 20 as const;
export const PILOT_AI_BUCKET_PREFIX = "studio-preview-ai:" as const;

export type PilotAiPurpose = "studio_classify" | "studio_answer" | "assistant_draft" | "campaign_generate";
export type PilotAiBlockReason = "pilot_branch_mismatch" | "pilot_budget_invalid" | "pilot_cohort_invalid" | "pilot_provider_invalid";
export interface PilotAiScope {
  workspaceId: string;
  actorId: string;
  purpose: PilotAiPurpose;
  conversationId?: string;
  runId?: string;
  providerSessionId: string;
}
export interface PilotAiAttemptScope extends PilotAiScope { attemptId: string; }
export interface PilotAiObservation {
  attemptId: string;
  state: "reported" | "unknown" | "rejected";
  inputTokens: number | null;
  outputTokens: number | null;
  providerRequestId?: string;
  reason: "ok" | "deadline_before_dispatch" | "provider_http_error" | "network_error" | "timeout" | "stream_interrupted" | "invalid_provider_response" | "missing_provider_request_id" | "incomplete_usage" | "settlement_record_failed" | "conflicting_evidence";
}
export interface PilotAiReservation { bucketKey: string; budgetDigest: string; slot: number; attemptId: string; }
export type PilotAiReserveResult = { ok: true; reservation: PilotAiReservation } | { ok: false; code: "ai_paused" | "ai_budget_reached" | "ai_accounting_pending" };
export type PilotAiPolicy = { state: "inactive" } | { state: "active"; bucketKey: string; budgetDigest: string; allowedWorkspaceIds: readonly string[] } | { state: "blocked"; reason: PilotAiBlockReason };
```

Implement `resolvePilotAiPolicy(env)` with these rules. It is inactive outside `VERCEL_ENV === "preview"` and when neither the exact branch nor `STUDIO_PREVIEW_AI_BUDGET_ID` is present. In strict mode it requires the exact branch, the existing valid budget-id rule, a nonempty trimmed `OPENCODE_API_KEY`, the effective OpenCode base URL and model (unset variables may use the existing OpenCode defaults, but any explicit value must match exactly), and a valid server allowlist from `STUDIO_CAMPAIGN_WORKSPACE_IDS`. Lowercase UUID values before returning them.

- [ ] **Step 4: Run the test and verify it passes**

Run: `npm exec vitest run lib/studio/pilot-ai.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add lib/studio/pilot-ai.ts lib/studio/pilot-ai.test.ts
git commit -m "feat(studio): define protected pilot AI policy and scope"
```

---

### Task 2: Persist atomic reservations, settlements and the operator baseline

**Files:**
- Create: `lib/repositories/pilot-ai-ledger.ts`
- Create: `lib/repositories/pilot-ai-ledger.test.ts`
- Create: `test/integration/neon-pilot-ai-ledger.integration.test.ts`
- Modify: `lib/repositories/workspace-read.ts`
- Test: `lib/repositories/workspace-read.followthrough.test.ts` (add an internal-event exclusion assertion there) or a new focused test beside it.

**Interfaces:**
- Consumes: `PilotAiPolicy`, `PilotAiScope`, `PilotAiReservation`, `PilotAiObservation`, `PilotAiReserveResult`, `PILOT_AI_MAX_ATTEMPTS`, `pilotAiBudgetDigest`, `pilotAiIdempotencyKey` from Task 1, and `withTransaction` from `lib/db/transaction.ts`.
- Produces: `pilotAiLedger(pool?)`, `recordPilotAiBaseline(pool, input)`, `PilotAiLedger`, and `readPilotAiStatus(pool, bucketKey)` with the signatures below.

```ts
export interface PilotAiLedger {
  reserve(input: { policy: Extract<PilotAiPolicy, { state: "active" }>; scope: PilotAiScope; attemptId: string }): Promise<PilotAiReserveResult>;
  settle(input: { reservation: PilotAiReservation; observation: PilotAiObservation }): Promise<{ ok: true } | { ok: false; code: "ai_accounting_pending" }>;
  status(bucketKey: string): Promise<{ count: number; startingCount: number | null; nextSlot: number | null; blocked: boolean }>;
}
export function pilotAiLedger(pool?: Pick<Pool, "connect">): PilotAiLedger;
export async function recordPilotAiBaseline(pool: Pick<Pool, "connect">, input: { bucketKey: string; expectedCount: number; evidenceDigest: string; operatorCode: string }): Promise<{ ok: true } | { ok: false; reason: "missing_bucket" | "count_mismatch" | "already_recorded" | "existing_attempts" }>;
```

Use these internal audit event names and idempotency keys. They are never added to owner Activity labels.

- Baseline: event `pilot.ai_baseline`, actor type `system`, `workspace_id` null, payload `{ version: 1, budget_digest, starting_count, evidence_digest }`, key `pilot-ai:v1:<digest>:baseline`.
- Reservation: event `pilot.ai_reserved`, the authorized `workspace_id` and `actor_id`, payload containing `{ version: 1, budget_digest, slot, attempt_id, workspace_id, actor_id, purpose, conversation_id, run_id, provider_session_id }`, key `pilot-ai:v1:<digest>:slot:<slot>:reserved`.
- Settlement: event `pilot.ai_settled`, same scope, payload containing `{ version: 1, budget_digest, slot, attempt_id, state, input_tokens, output_tokens, provider_request_id, reason }`, key `pilot-ai:v1:<digest>:slot:<slot>:settled`.
- Hold: event `pilot.ai_hold`, payload containing `{ version: 1, budget_digest, slot, attempt_id, reason }`, key `pilot-ai:v1:<digest>:hold`. Once present, every reserve for that budget returns `ai_accounting_pending`.

- [ ] **Step 1: Write failing ledger tests**

Add unit cases in `lib/repositories/pilot-ai-ledger.test.ts` for closed-code validation, malformed persisted records, duplicate provider identities, exact replay and conflicting settlement. In `test/integration/neon-pilot-ai-ledger.integration.test.ts` create a disposable database with the existing migration harness. Seed a `rate_limit_buckets` row at `request_count = 5`, record the baseline with evidence digest `"a".repeat(64)`, and assert:

```ts
expect(await ledger.reserve({ policy, scope, attemptId: firstAttempt })).toMatchObject({ ok: true, reservation: { slot: 16 } });
expect(await ledger.reserve({ policy, scope: secondScope, attemptId: secondAttempt })).toEqual({ ok: false, code: "ai_accounting_pending" });
expect(await ledger.settle({ reservation, observation: reportedObservation })).toEqual({ ok: true });
expect(await ledger.reserve({ policy, scope: secondScope, attemptId: secondAttempt })).toMatchObject({ ok: true, reservation: { slot: 17 } });
```

Add cases for missing baseline, a missing slot, unknown or incomplete observation, duplicate provider reference, conflicting replay, local `rejected` with zero counts and reason `deadline_before_dispatch`, exhaustion after 20, and two concurrent reserve calls. The concurrent case must show exactly one `{ ok: true }` and the other `ai_accounting_pending`.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm exec vitest run lib/repositories/pilot-ai-ledger.test.ts`
Run: `npm exec vitest run --config vitest.integration.config.ts test/integration/neon-pilot-ai-ledger.integration.test.ts`
Expected: FAIL before the ledger exists.

- [ ] **Step 3: Implement the ledger**

Each public operation opens a short transaction with a local lock timeout of at most 1500 ms and a short statement timeout. `reserve` must select `request_count` from the existing `rate_limit_buckets` row with `FOR UPDATE`. If the row, baseline or a hold is missing, or validation fails, return a refusal without modifying the row or inserting an attempt.

Under the lock, load the baseline and all `pilot-ai:v1:<digest>:%` records. Validate every prior slot from `starting_count + 1` through `request_count`. A slot is settled only when it has a matching reservation, a matching `pilot.ai_settled` record, and either complete reported usage with a valid provider ID or the specific local `rejected` zero case. A prior pending or unknown slot blocks. If `request_count >= 20`, return `ai_budget_reached`. Otherwise increment the counter once, insert `pilot.ai_reserved` with the next slot, commit, and return the reservation. Require a confirmed commit before returning success. Any database error or ambiguity returns `ai_accounting_pending`.

`settle` locks the same row, requires the unique current pending reservation for the slot and matching attempt ID, checks duplicate provider IDs across the budget, and inserts one `pilot.ai_settled` record. An identical replay returns `{ ok: true }`. A conflicting replay inserts `pilot.ai_hold` and returns `{ ok: false, code: "ai_accounting_pending" }`. Validate that `reported` has a provider ID matching the existing safe reference pattern and both nonnegative safe-integer token counts. `rejected` permits zero counts only for `deadline_before_dispatch`. All other observations must be stored as `unknown` and therefore continue to block the next reserve.

`recordPilotAiBaseline` locks the counter row and rejects a missing bucket, a count mismatch, an existing baseline or any pre-existing attempt records. It inserts the single system baseline record and never resets the counter. `readPilotAiStatus` is read-only and returns the baseline and latest state without exposing provider references.

Extend `INTERNAL_USAGE_EVENTS` in `lib/repositories/workspace-read.ts` with `"pilot.ai_reserved"`, `"pilot.ai_settled"` and `"pilot.ai_hold"`. Add a test showing those events do not appear in the owner Activity query.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `npm exec vitest run lib/repositories/pilot-ai-ledger.test.ts lib/repositories/workspace-read.followthrough.test.ts`
Run: `npm exec vitest run --config vitest.integration.config.ts test/integration/neon-pilot-ai-ledger.integration.test.ts`
Expected: PASS. Confirm no file under `neon/migrations` changed.

- [ ] **Step 5: Commit**

```powershell
git add lib/repositories/pilot-ai-ledger.ts lib/repositories/pilot-ai-ledger.test.ts test/integration/neon-pilot-ai-ledger.integration.test.ts lib/repositories/workspace-read.ts lib/repositories/workspace-read.followthrough.test.ts
git commit -m "feat(studio): add atomic pilot AI budget ledger"
```

---

### Task 3: Enforce strict evidence in every model transport

**Files:**
- Create: `lib/studio/pilot-ai-evidence.ts`
- Create: `lib/studio/pilot-ai-evidence.test.ts`
- Create: `lib/llm-pilot-attribution.test.ts`
- Modify: `lib/budgets/preview-ai.ts`
- Modify: `lib/llm.ts`
- Modify: `lib/llm-preview-budget.test.ts`
- Modify: `test/integration/studio-campaign.integration.test.ts`

**Interfaces:**
- Consumes: Task 1 policy/types, Task 2 `pilotAiLedger`.
- Produces: `pilotAiPolicy(env)`, `reservePilotAiAttempt({ scope, attemptId })`, `settlePilotAiAttempt({ reservation, observation })`, and the evidence helpers below. Add `pilotAi?: PilotAiAttemptScope` to `LLMOptions` and add `"ai_budget_reached" | "ai_accounting_pending"` to `LLMFailureCode`.

```ts
export interface PilotAiEvidence {
  providerRequestId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reason: PilotAiObservation["reason"];
  complete: boolean;
}
export function parsePilotAiJsonEvidence(data: unknown, headerRequestId: string | null): PilotAiEvidence;
export function createPilotAiStreamEvidence(headerRequestId: string | null): {
  observe(payload: unknown): void;
  finish(done: boolean): PilotAiEvidence;
};
export function observationFromEvidence(attemptId: string, evidence: PilotAiEvidence): PilotAiObservation;
```

- [ ] **Step 1: Write failing evidence and transport tests**

In `lib/studio/pilot-ai-evidence.test.ts`, assert:

```ts
expect(parsePilotAiJsonEvidence({ id: "cmp-1", usage: { prompt_tokens: 12, completion_tokens: 4 } }, "req-1")).toMatchObject({ providerRequestId: "cmp-1", inputTokens: 12, outputTokens: 4, complete: true });
expect(parsePilotAiJsonEvidence({ usage: { prompt_tokens: 12, completion_tokens: 4 } }, "req-1")).toMatchObject({ providerRequestId: "req-1", complete: true });
expect(parsePilotAiJsonEvidence({ id: "cmp-1", usage: { prompt_tokens: 12.5, completion_tokens: 4 } }, null)).toMatchObject({ complete: false, reason: "incomplete_usage" });
expect(parsePilotAiJsonEvidence({ usage: { prompt_tokens: 12, completion_tokens: 4 } }, null)).toMatchObject({ complete: false, reason: "missing_provider_request_id" });
```

For streams, feed frame IDs and usage frames. Assert the first stable frame ID wins, conflicting frame IDs are incomplete, usage frames are not summed, and `finish(true)` is complete only when an ID and final nonnegative safe-integer counts are present. Add a missing-`[DONE]` case that is incomplete.

In `lib/llm-pilot-attribution.test.ts`, stub `fetch` and prove the transport always admits before calling `fetch`. Cover success with one reservation, a classifier plus answer using two slots, a permitted fallback after a fully measured empty stream using a second slot, missing ID or incomplete usage returning `ai_accounting_pending` with no second fetch, and a failed action observation or ledger settlement returning `ai_accounting_pending` with no second fetch. Verify the order is reservation commit, fetch, action observation when present, then pilot settlement.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm exec vitest run lib/studio/pilot-ai-evidence.test.ts lib/llm-pilot-attribution.test.ts`
Expected: FAIL before the evidence and gate code exist.

- [ ] **Step 3: Replace the old pre-check with strict admission and settlement**

In `lib/budgets/preview-ai.ts`, remove the counter-only `allowGoPreviewCall` and `reservePreviewAttempt` entry points. Export `pilotAiPolicy` from Task 1 and the two adapters below. They resolve the policy, require a valid `PilotAiScope`, call the ledger, and map failures as follows: blocked policy or invalid scope to `ai_paused`, ledger exhaustion to `ai_budget_reached`, and ledger uncertainty or persistence failure to `ai_accounting_pending`.

```ts
export async function reservePilotAiAttempt(input: { scope: PilotAiScope; attemptId: string; env?: Record<string, string | undefined> }): Promise<PilotAiReserveResult>;
export async function settlePilotAiAttempt(input: { reservation: PilotAiReservation; observation: PilotAiObservation }): Promise<{ ok: true } | { ok: false; code: "ai_accounting_pending" }>;
```

In `lib/llm.ts`, apply `pauseState().ai` and the strict gate before any provider fetch in `llmCompleteDetailed`, `llmChatDetailed` and `llmChatStreamDetailed`. When the policy is active, require `opts.pilotAi` and a scope purpose permitted for the caller. Generate a fresh attempt ID when the caller has none. For action-backed calls, preserve the attempt ID supplied by `invokeProviderAttempt` from Task 5. Call `settlePilotAiAttempt` before returning success.

For JSON responses, replace the untracked success path with the existing tracked path whenever pilot mode is active. If the evidence is incomplete, call the existing action observation callback first when present with an `unknown` observation, settle the pilot attempt as `unknown`, and return `{ ok: false, code: "ai_accounting_pending", retryable: false, usagePending: true }` with no automatic retry. If the action callback or pilot settlement throws or rejects, return the same blocked result. A successful response may be exposed only after settlement succeeds.

For streaming responses, retain the existing delta forwarding and output deadline. Validate each frame through the pilot stream evidence helper. Only a clean `[DONE]` with a stable ID and final safe-integer token counts is `reported`. A missing ID, missing counts, conflicting IDs or counts, timeout, network error or interrupted stream settles as `unknown` and returns `ai_accounting_pending`. An explicit Stop remains a stop and settles the already-issued attempt without starting another. A fallback is allowed only after the first stream completed with reported complete usage and produced no text. An error response or a stream without an ID or final usage must not call fallback. Never return pilot-mode answer text as an `ok` outcome unless its settlement is durable. Preserve the existing behavior byte-for-byte when the policy is inactive.

- [ ] **Step 4: Update existing tests and run them**

Update `lib/llm-preview-budget.test.ts` to use the strict policy instead of the old counter-only mock. Update `test/integration/studio-campaign.integration.test.ts` to record a baseline before its budget assertions, using the real ledger API.

Run: `npm exec vitest run lib/studio/pilot-ai-evidence.test.ts lib/llm-pilot-attribution.test.ts lib/llm-preview-budget.test.ts lib/llm-chat.test.ts lib/llm-stream.test.ts lib/llm-outcome.test.ts lib/workspace/provider-usage.test.ts`
Expected: PASS with no live network calls. The existing 123-test baseline must remain green.

- [ ] **Step 5: Commit**

```powershell
git add lib/studio/pilot-ai-evidence.ts lib/studio/pilot-ai-evidence.test.ts lib/llm-pilot-attribution.test.ts lib/budgets/preview-ai.ts lib/llm.ts lib/llm-preview-budget.test.ts test/integration/studio-campaign.integration.test.ts
git commit -m "feat(studio): require durable attribution in preview AI transports"
```

---

### Task 4: Add the non-retryable owner notice and saved-work behavior

**Files:**
- Modify: `lib/studio/types.ts`
- Modify: `lib/studio/errors.ts`
- Modify: `lib/studio/copy.ts`
- Create: `lib/studio/pilot-ai-copy.test.ts`
- Modify: `lib/copy-studio-campaign.ts`
- Modify: `components/studio/use-campaign-submission.ts`
- Modify: `lib/repositories/studio-campaign-state.ts`
- Test: `lib/studio/pilot-ai-copy.test.ts`, `lib/studio/client.test.ts`, `components/studio/campaign-brief.test.tsx`, `components/studio/campaign-card.test.tsx`, `lib/repositories/studio-campaign-state.test.ts`.

**Interfaces:**
- Consumes: `LLMFailureCode` additions and the copy contract `copy.errors`.
- Produces: `StudioErrorCode` value `"ai_accounting_pending"` with status 503, non-retryable classification, and the exact localized notices below.

- [ ] **Step 1: Write failing UI and mapper tests**

Assert `normaliseStudioErrorCode("ai_accounting_pending")` returns that code and `isRetryableStudioError("ai_accounting_pending")` and `isRetryableStudioFailure("ai_accounting_pending")` are false. Assert the copy in all three Studio locales and all three campaign locales equals:

- English: `AI drafting is paused while we check the last request. You can still open saved work.`
- Hong Kong Chinese: `AI 草稿暫時停用，等我哋核對上一次請求。你仍然可以開啟已儲存的內容。`
- Taiwan Chinese: `AI 草稿暫時停用，我們正在核對上一次請求。您仍然可以開啟已儲存的內容。`

Assert `StudioCampaignCard` does not render Retry for a failed state whose usage is pending or whose failure reason is `ai_accounting_pending`, and renders a link to the saved task when the command is available. Assert the campaign brief or submission notice displays the new copy without clearing the saved draft or submitting again.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm exec vitest run lib/studio/client.test.ts lib/repositories/studio-campaign-state.test.ts components/studio/campaign-brief.test.tsx components/studio/campaign-card.test.tsx`
Expected: FAIL because the new error code and copy do not exist.

- [ ] **Step 3: Implement the error code and notices**

Add `"ai_accounting_pending"` to `studioErrorCodes`, `STUDIO_ERROR_STATUS` as `503`, and `errors.ai_accounting_pending` in all three `StudioCopy` locales. Keep it out of `isRetryableStudioError` and `isRetryableStudioFailure`. Add `accountingPending` to the campaign notice map in `lib/copy-studio-campaign.ts` with the same three strings. In `use-campaign-submission.ts`, map an `ai_accounting_pending` refusal to that notice instead of `limit` or `failed` and do not clear the saved request on that refusal. In `studio-campaign-state.ts`, treat an action run with error or failure reason `ai_accounting_pending` as usage-pending and non-retryable, while returning a null input hint. The card must show the saved-task link and must not show Retry while this state is active.

Use `copy.errors.ai_accounting_pending` when the Studio orchestrator persists an accounting-pending warning. Do not change approval, delivery, posting report, reminder, export or existing usage rows. The existing saved conversation, approved versions and export controls remain available.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `npm exec vitest run lib/studio/pilot-ai-copy.test.ts lib/studio/client.test.ts lib/repositories/studio-campaign-state.test.ts components/studio/campaign-brief.test.tsx components/studio/campaign-card.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add lib/studio/types.ts lib/studio/errors.ts lib/studio/copy.ts lib/copy-studio-campaign.ts components/studio/use-campaign-submission.ts lib/repositories/studio-campaign-state.ts lib/studio/client.test.ts lib/studio/pilot-ai-copy.test.ts lib/repositories/studio-campaign-state.test.ts components/studio/campaign-brief.test.tsx components/studio/campaign-card.test.tsx
git commit -m "feat(studio): add localized accounting-pending notice"
```

---

### Task 5: Bind authenticated scopes and stop unsafe continuations

**Files:**
- Modify: `app/api/studio/conversations/[conversationId]/messages/route.ts`
- Modify: `app/api/studio/_shared/studio-turn.ts`
- Modify: `lib/studio/orchestrator.ts`
- Modify: `lib/assistant/live.ts`
- Modify: `lib/workspace/runs.ts`
- Modify: `lib/workspace/provider-attempt.ts`
- Modify: `app/api/actions/[actionId]/run/route.ts`
- Test: the corresponding `*.test.ts` files, especially `app/api/studio/conversations/[conversationId]/messages/route.test.ts`, `app/api/studio/_shared/studio-turn.test.ts`, `lib/studio/orchestrator.test.ts`, `lib/assistant/live.test.ts`, `lib/workspace/provider-attempt.test.ts` and `lib/workspace/runs.test.ts`.

**Interfaces:**
- Consumes: Task 3 `LLMOptions.pilotAi`, `LLMFailureCode`; Task 4 `ai_accounting_pending` code and notice.
- Produces: server-built `PilotAiScope` values for Studio turns, assistant drafts and guided campaign runs, and an `invokeProviderAttempt` path that reuses the action attempt ID for the pilot reservation and enforces OpenCode identity on native assistant drafts.

- [ ] **Step 1: Write failing orchestration and wiring tests**

In `lib/studio/orchestrator.test.ts`, assert that when the classifier returns `{ ok: false, code: "ai_accounting_pending", retryable: false }`, `llm.answer` and `llm.classify` are each called at most once, no title rename occurs, a localized warning is persisted, and the result code is `ai_accounting_pending`. Add the same assertion for `ai_budget_reached` and `ai_paused`. Add an answer-stream test where a partial response returns `ai_accounting_pending`: the partial text is stored with the warning, no retry button is enabled, and the turn result is non-retryable.

In the route test, assert that the route supplies a server-generated provider session and the authenticated workspace, actor and conversation IDs, never values copied from the request body. In `lib/workspace/provider-attempt.test.ts`, assert that the action recorder receives an attempt, the pilot scope receives the same attempt ID, and the action observation is called before the pilot settlement. In `lib/workspace/runs.test.ts` and `lib/assistant/live.test.ts`, assert that native OpenCode calls pass `provider: "opencode"` and the appropriate `pilotAi` scope, including campaign runs.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm exec vitest run lib/studio/orchestrator.test.ts app/api/studio/_shared/studio-turn.test.ts "app/api/studio/conversations/[conversationId]/messages/route.test.ts" lib/assistant/live.test.ts lib/workspace/provider-attempt.test.ts lib/workspace/runs.test.ts`
Expected: FAIL because the scopes, attempt ID propagation and stop rules are missing.

- [ ] **Step 3: Implement the bindings and stop rule**

Add `from "node:crypto"` to the messages route. After authentication and conversation authorization, create one server `providerSessionId` with `randomUUID()` for the turn. Extend `studioTurnLlm(executionBudget, pilotAi?)` to accept `{ workspaceId, actorId, conversationId, providerSessionId }`. Its `classify` call uses purpose `studio_classify` and its `answer` call uses purpose `studio_answer`, both passing the same server scope to the LLM options. Pass `pilotAiConversationId: conversationId` through the route's `liveAssistant` adapter to `runLiveAssistant`.

Change `StudioTurnLlm.classify` to return `Promise<LLMOutcome>` so the orchestrator sees `retryable` and the new codes. In the classifier loop, stop after an explicit `retryable === false` result. If the final result is `ai_accounting_pending`, `ai_budget_reached` or `ai_paused`, return a persisted localized failure before title rename or the answer/draft call. Preserve the existing two-attempt behavior for thrown or retryable transient classifier failures. Map `accounting_pending` (from the LLM transport) to Studio `ai_accounting_pending` in the answer path and do not offer an automatic retry.

In `LiveRunInput`, add `pilotAiConversationId?: string`. After `runId` is queued in `live.ts`, build the scope with `workspaceId: input.context.workspaceId`, `actorId: input.membership.userId`, `purpose: "assistant_draft"`, `conversationId: input.pilotAiConversationId`, `runId` and `providerSessionId: runId` (or generate a provider session only when no conversation scope is supplied). Capture `const transport = input.llm || input.llmDetailed ? null : llmTransportIdentity()` before the call. Pass `provider: transport?.provider` and the scope to `invokeProviderAttempt`. Do not accept any workspace or conversation ID supplied in request JSON.

In `runs.ts`, after `runId` is queued, build the campaign scope when `input.campaign` is defined with the resolved `row.workspace_id`, `actorId: input.actorId`, `purpose: "campaign_generate"`, `conversationId: campaign.conversationId`, `runId` and `providerSessionId: runId`. Pass it to `invokeProviderAttempt`. Pass `provider: transport?.provider` for all native action runs so ordinary assistant drafts and actions receive the same missing-ID protection. When a pilot outcome is `ai_accounting_pending`, do not retry, finish the run with reason `ai_accounting_pending`, and preserve any already recorded usage. Return or throw `ai_accounting_pending` so the action route answers 503 and the UI uses the new non-retryable notice. Keep `provider_usage_pending` behavior for other existing flows.

Extend `invokeProviderAttempt` with an optional `pilotAi?: PilotAiScope` input. After it creates the action `attemptId`, pass `pilotAi: input.pilotAi ? { ...input.pilotAi, attemptId } : options.pilotAi` in the call options. Keep the existing untracked legacy path when no action recorder is available. Update `lib/workspace/runs.ts` and `lib/assistant/live.ts` callers and the route's allowed error mapping. Ensure `app/api/actions/[actionId]/run/route.ts` maps `RunError("ai_accounting_pending")` to HTTP 503 with `{ error: "ai_accounting_pending" }`.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `npm exec vitest run lib/studio/orchestrator.test.ts app/api/studio/_shared/studio-turn.test.ts "app/api/studio/conversations/[conversationId]/messages/route.test.ts" lib/assistant/live.test.ts lib/workspace/provider-attempt.test.ts lib/workspace/runs.test.ts`
Run: `npm exec tsc --noEmit`
Expected: PASS. Existing classifier retry tests, Stop tests and disconnected-answer tests remain green.

- [ ] **Step 5: Commit**

```powershell
git add "app/api/studio/conversations/[conversationId]/messages/route.ts" app/api/studio/_shared/studio-turn.ts lib/studio/orchestrator.ts lib/assistant/live.ts lib/workspace/runs.ts lib/workspace/provider-attempt.ts "app/api/actions/[actionId]/run/route.ts" "app/api/studio/conversations/[conversationId]/messages/route.test.ts" app/api/studio/_shared/studio-turn.test.ts lib/studio/orchestrator.test.ts lib/assistant/live.test.ts lib/workspace/provider-attempt.test.ts lib/workspace/runs.test.ts
git commit -m "feat(studio): bind pilot AI requests to authenticated scopes"
```

---

### Task 6: Add the operator baseline tool and preview runbook

**Files:**
- Create: `scripts/ops/pilot-ai-baseline.ts`
- Modify: `package.json` only to add `"ops:pilot-ai-baseline": "tsx scripts/ops/pilot-ai-baseline.ts"` if this repository convention is followed for existing operator scripts
- Modify: `docs/operations/smeassistant-pilot-provisioning.md`
- Modify: `docs/integration/DEPLOY.md`
- Test: `scripts/ops/pilot-ai-baseline.test.ts` if the script exposes arg parsing, otherwise cover `recordPilotAiBaseline` and script success through the Task 2 integration test.

**Interfaces:**
- Consumes: `recordPilotAiBaseline` and `readPilotAiStatus` from Task 2.
- Produces: a paused-only operator command that records the one authorized baseline and never calls a model, changes a key, resets a counter, sends mail or deploys anything.

- [ ] **Step 1: Write the failing operator-script tests**

Assert that the script refuses when `DATABASE_URL` is missing, when `--expected-count` or `--evidence-digest` is missing or malformed, when the bucket row does not exist, when the database count differs from `--expected-count`, when a baseline already exists, or when pre-existing pilot attempts exist. Assert that a valid invocation records one baseline and prints only the bucket digest prefix and count, never the database URL or provider key.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm exec vitest run scripts/ops/pilot-ai-baseline.test.ts test/integration/neon-pilot-ai-ledger.integration.test.ts`
Expected: FAIL before the script exists.

- [ ] **Step 3: Implement the command and document the exact paused handoff**

The command accepts `--budget-id <id> --expected-count <0-20> --evidence-digest <64-hex> --operator-code <restricted-ref>` and reads `DATABASE_URL` from the process environment. It prints only a JSON result with `bucketDigest` (first 16 hex characters), `startingCount`, `recorded`, and `reason` when refused. It calls `recordPilotAiBaseline`, and closes the pool in `finally`. It must not print environment values or SQL.

Update `docs/operations/smeassistant-pilot-provisioning.md` with a new section after the provider/key setup. Record that:

1. Keep `AI_DRAFTS_PAUSED=true` and verify the serving Preview is paused before reading or writing readiness data. No non-inference model-list check is needed for this step.
2. Verify the Preview deployment is the exact `codex/studio-reliability-pilot` revision, `VERCEL_ENV` is Preview, the budget variable is present, the model and base URL match `deepseek-v4.1-flash` and `https://opencode.ai/inference/go/v1`, and the allowed-cohort list contains only the approved practice workspace UUIDs.
3. In the isolated database, inspect the existing `rate_limit_buckets` row for `studio-preview-ai:<budget-id>` and the existing application evidence. Record the verified current count and evidence digest privately. Do not reset or create the row by this feature.
4. Run the operator command only after the private evidence review. The command records the single baseline and refuses on mismatch or existing attempts. It makes no inference request.
5. Verify `AI_DRAFTS_PAUSED=true` remains in effect, the counter count is unchanged by the baseline check (the baseline is not a reservation), and no new `pilot.ai_reserved`, `pilot.ai_settled` or `pilot.ai_hold` row exists from this step.
6. For rollback, pause AI first and verify the pause on the serving Preview. Keep the baseline, counter and ledger records. Never reset them or restore an older code path as a way to resume.
7. Keep the 503 `ai_accounting_pending` notice localized and non-retryable. Do not expose provider references or raw errors to owners.

Update `docs/integration/DEPLOY.md` with the release isolation rule. A release patch must be based on the tested `aae66c21` lineage after checking the remote, include only this reliability work, exclude the local follow-through commits and `neon/migrations/0025_studio_campaign_followthrough.sql`, and keep the existing branch-scoped `OPENCODE_API_KEY` in Preview only. Verify both practice workspaces and both exercise orders on the same revision before owner observation. A bounded live call remains a separate approval.

- [ ] **Step 4: Run the tests and docs checks**

Run: `npm exec vitest run scripts/ops/pilot-ai-baseline.test.ts test/integration/neon-pilot-ai-ledger.integration.test.ts`
Run: `git diff --check`
Expected: PASS and no whitespace errors. No baseline is recorded against a hosted database during this step.

- [ ] **Step 5: Commit**

```powershell
git add scripts/ops/pilot-ai-baseline.ts scripts/ops/pilot-ai-baseline.test.ts package.json docs/operations/smeassistant-pilot-provisioning.md docs/integration/DEPLOY.md
git commit -m "docs(studio): add paused pilot baseline and rollback runbook"
```

---

### Task 7: Prove the full flow and record release evidence

**Files:**
- Create: `test/integration/studio-pilot-ai.integration.test.ts`
- Modify only if a small fixture gap is found: `test/e2e/safety.ts` or a focused UI test. Do not add an external network or live key to fixtures.
- Create: `docs/superpowers/plans/2026-12-16-owner-studio-preview-ai-attribution-evidence.md` only after tests produce actual results. Keep private observations outside Git.

**Interfaces:**
- Consumes: all tasks above and the existing Studio/campaign/provider test harnesses.
- Produces: reproducible local evidence for reserve, settle, block, restart, scope, draft and campaign flows, plus the exact paused Preview checklist. No deployment, invitation, baseline write or inference is included.

- [ ] **Step 1: Add the end-to-end integration proof**

In `test/integration/studio-pilot-ai.integration.test.ts`, use the owned PostgreSQL fixture and a stubbed `fetch` that returns valid JSON and SSE with IDs and token counts. Set a valid strict Preview environment and a baseline at count 5. Assert:

```ts
expect(await llm.llmChatDetailed(messages, { pilotAi: classifyScope })).toMatchObject({ ok: true });
expect(await llm.llmChatStreamDetailed(answerMessages, { pilotAi: answerScope }, onDelta)).toMatchObject({ ok: true });
expect(await readPilotAiStatus(pool, bucketKey)).toMatchObject({ count: 7, startingCount: 5 });
```

Then return a response with missing request identity or incomplete counts and assert the outcome is `ai_accounting_pending`, no further `fetch` call occurs on a subsequent attempt from the other allowed workspace, and the same refusal remains after closing and reopening the database pool. Add an action-attempt case asserting the action observation is written before the pilot settlement and that only one reservation is created for that physical request. Add a wrong-scope, paused and misconfigured branch case with zero fetch calls.

- [ ] **Step 2: Run the integration proof and verify it passes**

Run: `npm exec vitest run --config vitest.integration.config.ts test/integration/studio-pilot-ai.integration.test.ts`
Run: `npm exec vitest run --config vitest.integration.config.ts test/integration/neon-pilot-ai-ledger.integration.test.ts test/integration/studio-campaign.integration.test.ts`
Expected: PASS with no external inference. Confirm the test stubs never allow an OpenCode request.

- [ ] **Step 3: Run the regression matrix**

Run the existing focused suites from Tasks 1 through 5, then:

```powershell
npm exec tsc --noEmit
npm exec eslint lib/studio/pilot-ai.ts lib/studio/pilot-ai-evidence.ts lib/repositories/pilot-ai-ledger.ts lib/budgets/preview-ai.ts lib/llm.ts app/api/studio/_shared/studio-turn.ts lib/studio/orchestrator.ts lib/assistant/live.ts lib/workspace/runs.ts lib/workspace/provider-attempt.ts scripts/ops/pilot-ai-baseline.ts
$env:CONVERSATION_STUDIO_ENABLED = 'true'
$env:SME_TEST_WEBPACK = '1'
npm exec playwright test --config playwright.acceptance.config.ts e2e/acceptance/studio-campaign.spec.ts
```

Expected: TypeScript and focused ESLint pass with no new warnings, and the existing local campaign browser cases pass. The browser harness uses its local fixture server and does not call OpenCode. If no browser run is possible on the host, record the exact skipped command and reason rather than claiming it passed.

- [ ] **Step 4: Record the paused Preview handoff**

Write the evidence summary outside Git or in the ignored `.superpowers` area. Include exact local commands and results, the tested commit, the active baseline count if one was recorded only by a separately approved operator action, and the pause state. Do not write provider references, credentials, owner identifiers, private observations or live request IDs to Git. Do not push, deploy, enable a pilot flag, create a baseline on a hosted database or run a model call in this task.

- [ ] **Step 5: Commit the proof**

```powershell
git add test/integration/studio-pilot-ai.integration.test.ts
git commit -m "test(studio): prove atomic pilot AI attribution and blocked retries"
```

## Plan Self-Review

- **Spec coverage:** Each spec section maps to a task: strict preview policy and scope (Task 1), atomic reservation, baseline and internal events (Task 2), strict JSON and stream evidence plus transport admission and fallback rules (Task 3), localized notice and non-retryable UI (Task 4), authenticated route, orchestration, action reuse and OpenCode identity (Task 5), operator baseline and release isolation (Task 6), and end-to-end proof plus paused handoff (Task 7).
- **Step scan:** Every task starts with an assertion or contract, ends with a verification command and one commit, and names the exact files and exported interfaces needed by later tasks. Test bodies use deterministic fixture IDs and counts. No step asks an implementer to infer a billing rule or reset a counter.
- **Type consistency:** Task 1 defines `PilotAiScope`, `PilotAiObservation`, `PilotAiReservation` and `PilotAiPolicy`. Task 2 consumes them. Task 3 adds `LLMOptions.pilotAi` and failure codes. Task 4 adds the matching Studio error code and copy. Task 5 passes the exact scope into `studioTurnLlm`, `runLiveAssistant` and `runAgentForAction`.
- **Review Focus:** The five listed risks each have an owning task. Valid text without attribution is covered by Task 3 and Task 5, cross-shop pending evidence by Task 2 and Task 3, concurrent exhaustion by Task 2, action-attempt reuse by Task 5, and branch/cohort/health-probe bypass by Task 1 and Task 3.
- **Proportion:** The plan names interfaces and decisive values rather than reproducing the application. The only code blocks are the new public contracts and the test assertions that pin the shared stop rule.
