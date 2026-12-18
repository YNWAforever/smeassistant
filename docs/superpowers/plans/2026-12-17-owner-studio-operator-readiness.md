# Owner Studio operator readiness plan | HK-01 and TW-02

**Draft · 17 December 2026 · Desktop only · Live rehearsal HOLD · Both invitations HOLD**

**Goal** — Give the operator and reviewer enough evidence to decide whether to request a single protected rehearsal. This document records a plan. Its unchecked boxes are future checks.

**Design** — [Approach A](../specs/2026-12-17-owner-studio-operator-readiness-design.md) keeps the original ledger. Run the paused preflight and evidence review independently, then combine their results. The team can verify the pause while slot 6 is blocked.

**Tools** — [Session controls](../../operations/pilot-ai-session.md), [reconciliation](../../operations/pilot-ai-reconciliation.md), Vercel Preview metadata, the isolated Neon reader, local Vitest fixtures and the restricted operator pack. The operator performs checks, the reviewer compares evidence, and the facilitator holds outreach.

## Scope and last recorded state

| Item | Reference to verify again |
| --- | --- |
| Protected source | PR #228, `codex/studio-reliability-pilot`, `f8455aa4a01c951053c39bd47f53bcbb62f18b1b` |
| Stable alias | `smeassistant-studio-reliability.vercel.app` on the pinned team and `smeassistant` project. Last recorded READY, Preview, SSO protected, AI/mail/scans paused. |
| Incident build | `e20f978bf022a5347509ae50d680de5882694d1e` on December 16. Keep this distinct from the candidate under review. |
| Original ledger | One baseline starting at 5, one reservation and one raw settlement at slot 6, no reconciliation or hold row. Count 6 of 20. `blocked=true`, `nextSlot=null`. |
| Capacity | 14 nominal reservations × US$0.05 = US$0.70 under the non-renewing US$1 ceiling. **Zero authorized now.** This says nothing about provider usage or available Go allowance. |

Keep `AI_DRAFTS_PAUSED=true` locally and remotely. The preflight excludes provider requests, login codes, edits, deployments, alias moves, grants, recovery commands, invitations, billing, publishing and production operations. Keep the December 14 UAT incident quarantined and Eldage unconfirmed. Never use the UAT session ID for slot 6. Keep raw evidence, identities, signatures and operator records outside Git. Do not capture addresses, credentials, prompts or replies.

## 1. Run the paused preflight after read access is authorized

Use the checklist below without creating an approval or journal. The existing `ops:pilot-ai-session` plan mode requires a real current approval window and stops at `budget_blocked`. It cannot establish readiness here. The reconciliation dry run takes a row lock and belongs to step 4.

Record each check as **pass**, **fail** or **unverified**, with UTC time, operator code and private evidence reference. If the target or pause cannot be verified, stop hosted inspection and keep the hold. If accounting is the only blocker, finish independent checks.

- [ ] **Pin the source.** Match the linked `.vercel/project.json` to independently pinned team and project IDs. Match the exact Git SHA, repository, branch, Preview target, READY source deployment ID and stable alias. Exclude production aliases and an active temporary session. Confirm the checks for that SHA. An unauthenticated `HEAD /en/owner/sign-in` with redirects disabled must point to Vercel SSO. A public page or app sign-in alone fails.
- [ ] **Verify pauses and isolation.** Check effective branch values for `AI_DRAFTS_PAUSED`, `MAIL_PAUSED` and `SCANS_PAUSED` against literal `true`. Missing, empty or `false` fails. Check the served deployment's paused configuration from its own evidence separately. A branch setting alone cannot establish what an existing build serves. Confirm the database and Auth both point to the isolated branch. Verify publishing, billing, schedules and follow-through are off. Check `https://opencode.ai/inference/go/v1`, `deepseek-v4.1-flash`, branch-only key binding and budget match by metadata or private equality checks. Never export the environment.
- [ ] **Read snapshot A.** Confirm `PILOT_AI_SESSION_DATABASE_URL` targets the isolated branch. Check effective SELECT and row visibility on `rate_limit_buckets` and `audit_events`, no write grants, runtime role membership or RLS bypass. If the role or policies are missing, stop that read and report the provisioning gap. Never substitute an admin connection.
- [ ] **Match the ledger.** Use `readPilotAiStatus(pool, pilotAiBucketKey(pinnedBudgetId))` from `lib/repositories/pilot-ai-ledger.ts`. In a separate `REPEATABLE READ, READ ONLY` transaction, filter `audit_events` by the bound `idempotency_key` prefix `pilot-ai:v1:<budgetDigest>:`. Compare event types, counts and immutable fields in memory. Use only the slot 6 fields listed in step 2 for matching. No `FOR UPDATE` or raw payload output. Match the private baseline digest, event counts and slot identity to the table above. A zero count with a null starting count can indicate a failed read. It never establishes an empty allowance.
- [ ] **Inspect the two session controls.** Record the initial settings for comparison with B. Check `STUDIO_PREVIEW_AI_SESSION_ID` and `STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS` individually for presence, effective value class and source scope. Require exclusive branch Preview scope for any existing entries. A shared, Production, partial or unexplained pair needs review. Keep values private. See the decision table below.
- [ ] **Verify practice access.** Check `STUDIO_CAMPAIGN_ENABLED=true` and the exact two IDs in `STUDIO_CAMPAIGN_WORKSPACE_IDS` against the private mapping. Use an authorized access report, separate from the ledger reader, to confirm one accepted owner per practice shop, correct location and no cross-shop access. Check the confirmed offer, currency, validity and channel for each. Use existing role, revocation and rollback evidence for the candidate. Mark missing evidence unverified. No impersonation, sign-in or account changes.
- [ ] **Read snapshot B.** Close A first. Repeat using fresh transactions after the checks, including the alias, SHA, protection, pauses, scope and event fingerprints. Require **6 → 6**, identical baseline and history, no new events, no journal, no temporary deployment and zero provider calls by the preflight. Even an unchanged count with different history requires review. Preserve both readings and stop on drift.

| Observed session configuration while paused | Operator decision |
| --- | --- |
| Both missing | Record unprovisioned. The live runner updates existing entries and cannot start from absence. Request separate provisioning only if needed. |
| Both present, intentionally inactive and branch-only | Record dormant and verify the policy rejects the pair in a fixture. A malformed value of unknown origin is a finding. |
| Documented UUID placeholder with cap `1`, or a previous session pair | The placeholder passes syntax validation. Check provenance and any prior restoration record. This pair proves neither approval nor live readiness. No change during preflight. |
| Wrong scope, unexplained value, one missing, or unreadable | Hold and identify the exact gap without printing values. |

A future approved session must replace **both** values with a fresh journal UUID and the approved integer cap of 1–3 while paused, then read both back. The cap is shared across calls in that session. It cannot prove which shop or person used them. Verify operator exclusivity separately.

## 2. Match the December 16 incident

- [ ] Read restricted record `11-Live-preview-session-02-approval-and-evidence.md`. The HK$88 ordinary Studio turn was submitted at **22:38:32 HKT**, slot 6 was observed reserved at **22:38:45**, and the unknown settlement was observed at **22:39:46** (14:38:32–14:39:46 UTC). Use this interval to find candidates. Time alone cannot attribute a request.
- [ ] From `pilot.ai_reserved` for the pinned budget and slot 6, privately match `budget_digest`, `attempt_id`, `workspace_id`, `provider_session_id`, purpose and creation time. Join `pilot.ai_settled` by budget, slot and attempt. Expect `unknown` / `provider_http_error`, no request ID and null input/output tokens. Use the reservation for the workspace. Historical rows can lack the later `pilot_session_id` field. Never substitute it for the OpenCode session.
- [ ] Review only an authorized provider record for the pilot service identity, matching model and exact session. Require a unique link to this attempt and agreement with every known field. Retain the original privately, hash the original bytes with SHA-256 and have the reviewer independently reproduce the match. No support contact without separate approval.

| Accept exactly one route | Minimum provider evidence | Proposed disposition |
| --- | --- | --- |
| `provider_usage_export` | Exact request ID and measured nonnegative integer input and output token counts, at least one positive | `reported` |
| `provider_rejection_confirmation` | Explicit confirmation that this specific attempt was rejected before inference with zero input, zero output and no usage. Include the request ID if issued. | `rejected_unbilled` |

Missing logs, aggregate allowance exhaustion or reset, a generic HTTP error, elapsed time and an unrelated session are insufficient. If neither route is proven, mark **evidence missing**, preserve the block and stop the reconciliation track. Do not retry, refund, replace the budget or recreate the baseline.

## 3. Prove session behavior offline

Use the exact candidate with no hosted credentials, provider access or live database URLs. Run these existing tests with fake controls and disposable local PostgreSQL only. Record the revision, exit status, passing cases and any skips. A failed setup, skipped suite or case without a matching assertion stays unverified. In particular, check cap 2 separately if only the endpoint values are covered.

```powershell
pnpm exec vitest run lib/operations/pilot-ai-session.test.ts lib/operations/pilot-ai-session-controls.test.ts lib/operations/pilot-ai-session-store.test.ts scripts/ops/pilot-ai-session.test.ts lib/studio/pilot-ai.test.ts lib/operations/pilot-ai-recovery.test.ts lib/repositories/pilot-ai-ledger.test.ts scripts/ops/pilot-ai-reconcile.test.ts
pnpm exec vitest run --config vitest.integration.config.ts test/integration/pilot-ai-session-status.integration.test.ts test/integration/neon-pilot-ai-ledger.integration.test.ts test/integration/studio-pilot-ai-recovery.integration.test.ts
```

| Review focus | Evidence to retain from the tests or a fixture exercise |
| --- | --- |
| Wrong source, SSO, pauses or blocked ledger | Refusal before any live change. A blocked ledger stays blocked even with a good deployment. |
| Invalid session or cap drift | Missing or malformed UUID, cap outside 1–3 and failed read-back prevent dispatch. Valid caps 1, 2 and 3 bound reservations. |
| Concurrent or hidden calls | Classification, retries, answers and fallback count against one atomic cap. Excess calls stop before dispatch. Historical slots still count toward 20. |
| Expiry, crash or interruption | At most 20 minutes with the final 90 seconds reserved for recovery. Pause first, restore verified source and SSO, retire only matching temporary deployments, verify removal. A failed recovery stays held. |
| Wrong or repeated evidence | Wrong attempt, workspace, session, signature or stale statement fails. Exact replay adds nothing. Conflicting or reused evidence must never reach an operator apply. |

**Proposed reusable preflight.** If automated later, give the checker only `getDeployment`, `getAlias`, `probeProtected`, `getBranchControls`, scoped metadata reads and the SELECT-only snapshot reader. Return separate control, provisioning, ledger and change results. Test that a blocked 6/20 still reports the other checks, a changed second snapshot fails, and an unreadable scope never passes. Exclude approval, journal, restore, provider and write interfaces. Until that tool exists, use step 1 directly.

## 4. Review reconciliation separately

- [ ] Only after a unique match, use the [signed statement schema](../../operations/pilot-ai-reconciliation.md#signed-statement). Bind the original evidence digest, budget, slot, attempt, workspace, provider session, pinned allowlisted operator, model, disposition and usage. Use canonical UTC `issuedAt` at or after reservation, never in the future and no more than 24 hours old at verification. Sign the exact UTF-8 bytes offline with the approved Ed25519 authority. Keep the private key offline. The CLI reads the detached signature as **binary** and encodes it internally. Decode any archived base64 copy before use.
- [ ] **Check the runner offline first.** At `f8455aa4` the `ops:pilot-ai-reconcile` package script omits the `react-server` condition required by the ledger import. Its local help check exited 1. The following invocation printed help and exited 0 with no hosted credentials. This checks startup only.

```powershell
node node_modules/tsx/dist/cli.mjs --conditions=react-server scripts/ops/pilot-ai-reconcile.ts --help
```

- [ ] **Separate restricted review.** With a matched record and authorization for this runner, check the isolated target, pinned public key and pause again. Use the [reconciliation environment](../../operations/pilot-ai-reconciliation.md#run-the-operator-command) and set `$statementPath` and `$signaturePath` to the two verified private file paths. The dry run below takes a counter row lock and writes no ledger events. Keep it outside the SELECT-only preflight.

```powershell
node node_modules/tsx/dist/cli.mjs --conditions=react-server scripts/ops/pilot-ai-reconcile.ts --statement $statementPath --signature $signaturePath
```

- [ ] Expect `outcome=dry_run`, slot 6, exact disposition, request-ID presence and counts, proposed `nextSlot=7`. The stored state remains blocked. Any unexpected result, including prior reconciliation, requires independent read-back. **Stop for explicit approval before any append.**
- [ ] If an append is later approved, revalidate the identical signed bytes and current state. Verify exactly one matching `pilot.ai_reconciled`, no hold, original reservation and raw settlement intact, baseline 5, count 6, effective `blocked=false`, `nextSlot=7`. Keep all three pauses true. Repeat step 1 with this new expected state. Even a proven rejection consumes slot 6.

## 5. Hand off the desktop decision

| Study code | Practice evidence only | Later owner order |
| --- | --- | --- |
| HK-01 | `studio-practice-hk` · HK$88 lunch · Google Business | Cantonese · ordinary Studio, then guided brief |
| TW-02 | `studio-practice-tw` · NT$180 offer · Instagram | Taiwan Traditional Chinese · guided brief, then ordinary Studio |

- [ ] **Rehearsal request only.** Require cleared accounting, verified controls, session provisioning, current included Go capacity with paid overflow off, and a clean repeated preflight. Request a new, single-turn approval identifying the exact build, shop, location, action, cap and UTC window. The December 16 approval expired. Never treat a proposed next slot as permission.
- [ ] **Invitations stay held.** Separately review rehearsal, attribution, pause restoration, release, access and rollback evidence, approved owner workspaces, [field guide](../../implementation/owner-platform-v1/STUDIO-PILOT-FIELD-GUIDE.md), desktop scope, localized scripts and outreach approval. Record physical phone testing as deferred. No automatic invitation or rollout follows a successful rehearsal.
- [ ] **Facilitator preparation.** Enter owner observations only after consent. Plan for a real confirmed offer due within two weeks, comparable example, agreed follow-up windows and retention/withdrawal explanation. Record timing, coaching, corrections, chosen version and delivery separately. Posting stays unknown until owner-reported. Never ask an owner to publish. Keep expansion, follow-through and KinnsoOS gated on findings.

The private record should carry the two snapshot times, redacted checks, evidence classification, reviewer code, outstanding gap, next authorized action and three independent decisions for reconciliation, rehearsal and outreach. Leave every unresolved decision on **HOLD**.
