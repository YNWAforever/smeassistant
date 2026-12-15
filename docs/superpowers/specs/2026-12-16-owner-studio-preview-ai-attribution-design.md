# Owner Studio pilot · Account for every AI request

**16 December 2026 · Option A selected · Design proposed for review**

## Decision for the owner pilot

Keep ordinary Studio and the guided campaign on the same protected Preview. Before either can send another AI request, the app must be able to identify the previous request and account for its usage. If it cannot, both pilot workspaces wait. Owners can still open saved work, review an existing version and use permitted exports. A pause never submits another request.

This design covers the reliability fix only. It preserves the [clean-room limits](2026-12-14-owner-studio-clean-room-pilot-design.md), the later approval of DeepSeek V4.1 Flash 1214 and the desktop-only study order. It grants no permission for live calls, hosted writes, release, outreach or spending.

## What needs fixing

On the tested candidate `aae66c21`, a single ordinary message can use several requests. `studioTurnLlm` in `app/api/studio/_shared/studio-turn.ts` calls the classifier and streaming answer without a durable attempt recorder. `lib/studio/orchestrator.ts` retries a failed classifier once and can continue to an answer. `lib/llm.ts` can replace a failed stream with a second request before any visible text. A final message token count cannot account for those intermediate requests.

The Preview counter already reserves once per transport attempt. It records a count without the provider evidence needed to allow the next dispatch. Ordinary assistant drafts already use `invokeProviderAttempt` in `lib/assistant/live.ts`, but omit the provider identity that makes guided drafts stop when a request ID is missing. The ordinary spend check can skip its database read when daily limits are unset. A conversation lock cannot protect a shared allowance across two shops.

**Local baseline on 16 December.** Two Vitest runs at `5525e406` passed 313 tests across 11 files with test retries disabled. The seven transport, budget, usage, adapter and orchestration suites passed 123 tests. Four more suites for message routing, ordinary drafts, provider attempts and daily spending passed 190. These tests exercise existing behavior, including retries. The shared stop rule still needs its own failing cases and implementation. No live AI call was made.

## Approaches

The operator chose **A**, resolving reliability before the first two owner sessions. **B**, another simulated rehearsal alone, can demonstrate a failure without preventing it. **C**, a KinnsoOS concept, leaves the comparison exposed to that failure. Simulated requests are the first check in A.

My proposed implementation keeps streaming and enforces the same admission check at each of the three existing model transports. Recording only the final chat message misses retries. Disabling streaming would change the ordinary Studio experience being timed. Reusing the existing counter and internal audit events keeps this bounded to the 20-attempt pilot and avoids creating a new table or adding tasks to the owner workspace.

## Admission and storage

1. **Identify the pilot on the server.** On Vercel Preview, the reliability branch or the presence of `STUDIO_PREVIEW_AI_BUDGET_ID` requires strict checks. Require both the exact `codex/studio-reliability-pilot` branch and a valid existing budget. A mismatch, malformed cohort, paused generation, missing scoped key, unexpected endpoint or model, invalid size or expired deadline prevents dispatch. Keep production, development and unrelated previews on their existing paths. Check protected deployment metadata and effective configuration before any later unpause.
2. **Bind the source.** Accept only authorized ordinary turns and their assistant drafts, plus guided campaign generations, revisions and corrections. Use the authenticated workspace, role, location, conversation permissions and server-validated pilot workspace list. Keep the guided feature gate for campaign operations. Unscoped callers, including the model health probe, cannot spend the pilot allowance. Use a fresh server UUID for an ordinary provider session per turn and retain the existing run ID for drafts. Never use a client cancellation token as proof of identity. Give each physical request a unique attempt ID, reusing the action attempt ID where one exists.
3. **Carry forward the counter.** Preserve the existing non-renewing US$1 limit of 20 reservations at US$0.05 each. Use the same `rate_limit_buckets` row. While paused, reconcile the previous count against the isolated rehearsal evidence, including any unresolved attempts. During an approved Preview handoff, an operator records the verified starting count and evidence digest once in a private system audit event for this budget digest. Lock the counter and confirm it still matches before recording the baseline. The application cannot adopt a new baseline on a request. Missing or inconsistent records keep generation off. No reset, implicit creation, new allowance, inferred historical ID or refund.
4. **Reserve atomically.** In a short transaction lock that row with `FOR UPDATE`. In a subsequent read under the lock verify the baseline, contiguous reservations from the next slot after the baseline through the current count, and a complete matching settlement for each. Check exhaustion. Increment once and insert an internal reservation into `audit_events` in that transaction. Require a confirmed commit before calling the provider. Refuse on contention or uncertainty. Never hold a database transaction across network I/O. A concurrent tab, another workspace or a restarted process must see the pending attempt.
5. **Finish durably.** Under the same budget lock, append the matching observation. Build versioned `idempotency_key` values from a namespace, budget digest, slot and event kind. Validate the exact attempt and scope. Identical replays are harmless. Conflicting observations, duplicate provider IDs across attempts, malformed records or failed persistence block further dispatch. Keep a durable hold for conflicting evidence. Use strict repository writes, since `recordNeonEvent` can swallow insert failures. Keep these events separate from owner Activity, exports, notifications and engagement metrics. Extend `INTERNAL_USAGE_EVENTS` in `lib/repositories/workspace-read.ts` and test the read paths.

Store only identifiers needed to match the authorized workspace, turn or run, provider session, attempt and slot, purpose, model, times, validated provider reference, measured token counts, outcome and closed reason code. Use a system event for the budget baseline. No prompt, reply, customer details, email, keys, raw errors or authorization headers enter this record or normal logs. Only the private operator check may read provider references. The budget reservation limits attempts. It is never a reported charge.

## When a second request is safe

| Observed state | Behavior in the pilot |
| --- | --- |
| Refused before reservation | No network request or reservation. A refusal ends the turn. |
| Reserved and provably never dispatched | Retain the slot. Record a local refusal only when the transport was never called. A crash or lost acknowledgement stays unresolved. |
| Valid provider ID and complete, reliable usage | Persist both token counts, including measured zeros. After commit, allow the next eligible step within the same budget and deadline. |
| Missing ID, incomplete usage, ambiguous error, interruption or unconfirmed write | Preserve evidence, block every new pilot dispatch and end the turn without an automatic retry. Never infer a zero from an HTTP error. |
| Late evidence | Only the original matching attempt may settle within the existing cleanup window. No late text or automatic replay. An unresolved record remains blocked across restart. |

For JSON use the validated completion `id`, with validated `x-request-id` as fallback, following the existing tracked transport. For streams collect the stable completion ID from frames, including metadata-only frames, with the header as fallback. Accept a final usage record with two nonnegative safe integers and a clean stream terminator. Reject conflicting frame IDs or final counts. Never add cumulative frames together. Confirm the provider actually supplies this evidence before certifying the live path.

Keep the existing maximum of one classifier retry and one non-streaming fallback. Each requires an eligible failure with **durably settled** usage, time remaining and a fresh slot. A fully measured, empty stream before any text can qualify. An ambiguous network failure cannot. Never fall back after visible text. A fully measured but invalid classifier response may use the existing safe answer path. A pending classifier cannot reach an answer, draft, title update or retry. When a response has valid text but lacks settlement evidence, never turn that response into an approvable version. Preserve the guided length-correction limit and require the same check before a correction.

For action-backed requests keep the existing action-run recorder and provider session. Require OpenCode identity on ordinary assistant drafts too. Confirm the existing action observation first, then write the matching pilot settlement. Either failure keeps the budget blocked. Never make a second reservation for the existing recorder or add its costs again to message or action totals. Ordinary classification and answer accounting must work without an action. No changes to approval, delivery usage or posting reports.

## What owners see

Keep the existing Stop and disconnect behavior and the 50-second work and 55-second finalization deadlines for ordinary Studio. Stop ends output and prevents fallback. Disconnect does not cancel accounting. Use the request lifetime for bounded settlement. A late observation cannot create a new reply or version. If the stream fails after text appears, label it interrupted. An explicit Stop still takes precedence and retains the existing stop notice.

Show a localized, non-retryable notice when accounting is unresolved, using the existing warning area. Proposed English copy is “AI drafting is paused while we check the last request. You can still open saved work.” Provide equivalent Hong Kong and Taiwan Chinese. Avoid claims about whether a charge occurred. Never expose another shop, request details or a retry control for a held attempt.

## Proof before release

- First reproduce the current gaps with fake responses. Assert network calls, committed records and ordering independently. Use test IDs and a disposable PostgreSQL database. No external inference.
- A successful classifier and answer use two distinct reservations. A permitted fallback adds exactly one. A classified assistant draft and a guided draft each link their action attempts once. Check a guided correction and a blocked correction.
- Cover missing, malformed and repeated IDs, missing counts, split stream frames, a disconnected owner, Stop, timeout, late response, failed insert, lost commit acknowledgement and process restart. Show no next fetch after uncertainty, even with optional daily limits unset.
- Race both shops and both modes against one allowance. Prove one pending request at most, a preserved prior balance and refusal after slot 20. Verify wrong scope, missing configuration, expired work and paused access cause no dispatch. Check localizations, Activity privacy, saved work and unchanged production behavior.
- Run existing provider, Studio, guided campaign, database and browser checks. Protected Preview verification starts paused with no model probe. Recheck both workspace mappings, role restrictions, branch, exact revision, remaining allowance, prior evidence and shutdown controls. A later bounded live check requires its own approval. Keep invitations on hold until release, study, script and outreach approval are recorded. Obtain consent before observation.

## Release isolation and rollback

Base any eventual release patch on the tested `aae66c21` lineage after checking the remote. Keep the local follow-through commits and migration outside the release. Do not move the key to another branch. After any separately approved release, verify both exercises on the same revision before observation. For rollback, pause AI first and verify the pause on the serving Preview. Preserve the counter and history. Restoring older code never authorizes resumption.

The legacy UAT run stays quarantined and Eldage stays unconfirmed. Publishing, outbound jobs, live scans, billing, follow-through and integrations stay off. No new recovery endpoint or automatic reconciliation. A lasting hold needs separate operator evidence review. The implementer may choose internal type names, module layout and fixture construction within these rules.
