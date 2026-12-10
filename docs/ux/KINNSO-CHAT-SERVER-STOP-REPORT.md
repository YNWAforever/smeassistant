# Ask Kinnso: Stop ends the reply on the server

Status: **built and verified locally, 2026-12-11.** Branch `fix/kinnso-chat-server-cancel`, on top of `fix/kinnso-chat-top4` (c962364c). Not pushed, no PR, no migration, nothing applied to any hosted database. Hosted acceptance against Neon is **not run**.

## Problem

A turn is durable. The SSE route only set `clientGone` when the browser disconnected; the orchestrator kept running, paid for the rest of the reply and saved it. c962364c made the client honest about that (a neutral "may still finish" notice plus quiet re-checks), but the reply the owner asked to stop was still generated, charged and stored.

## Decision: Postgres LISTEN/NOTIFY on the turn's own session

The turn that holds the conversation's advisory lock (`lib/studio/turn-session.ts`) now also runs `LISTEN kinnso_turn_<turn id>` on the same private, session-affine connection. The new cancel route, on whatever instance receives it, sends `pg_notify(channel, payload)` through the ordinary application pool. PostgreSQL delivers the notification to the listening session and the turn aborts.

Why this and not a polled cancel row:

| | LISTEN/NOTIFY (chosen) | Cancel row polled between deadline checks |
|---|---|---|
| Latency | Immediate: the session is idle while the provider streams, so the notification arrives at once | Bounded by the poll interval; the provider stream is not a loop the orchestrator controls |
| Cost while nobody presses Stop | Nothing | A query every tick for every running turn (up to 50 s) |
| Schema | None | New table, migration, retention clean-up |
| Lost signal | Only if the listening connection dies, and then the session is destroyed and its writes are fenced anyway | Durable |
| Race with a turn that is not listening yet | Closed by ordering (below) | Durable row covers it |

The one weakness of NOTIFY, a signal sent before anybody listens, is closed by ordering: the route LISTENs right after taking the lock and **before** it returns the SSE headers, and the client only sends a cancel **after** it has the headers. A Stop pressed earlier is held by the client and delivered the moment the headers arrive (`onAccepted`).

Neon: the turn session uses the direct (non-pooler) endpoint, where LISTEN works. NOTIFY is a plain statement and works through the pooler. Both reach the same primary compute. This is **not verified against hosted Neon**; the integration test uses an owned `postgres:16` container.

## How a stop runs

1. **Client.** `send()` creates a turn id (`crypto.randomUUID()`) and sends it in the body. `stopTurn()` stops the UI at once and shows "Stopping this reply…". If the headers have arrived it calls `POST …/messages/cancel` and aborts the fetch; otherwise it waits for them, then does both.
2. **Cancel route** (`app/api/studio/conversations/[conversationId]/messages/cancel/route.ts`): flag → body (`workspaceId`, `turnId` UUIDs) → membership → `studio_cancel` rate limit (120/h, fail-closed) → conversation access (404 when missing, foreign or out of location scope; 403 for a read-only member) → `pg_notify` → wait up to 4 s for the conversation's advisory lock to disappear from `pg_locks`. Answers `200 {status:"ended"}` or `202 {status:"pending"}`.
3. **Turn.** The listener checks that the payload names **this conversation and the person who started the turn**, so a turn id alone cannot stop a teammate's reply or one in another workspace. It aborts an `AbortController`. `cancellableBudget()` folds that signal into the work budget the route passes to the classifier, the answer stream and the live draft assistant. The existing transport aborts its fetch on a budget signal, so the provider stream ends immediately.
4. **Orchestrator** (`cancelSignal`): checks at the start, before the user's message is saved, after classification, after the answer stream, after or around a live draft, and in the stored-failure path.
5. **Cleanup.** The usual `finally` and lifetime finalizers release the lock. Usage already settled by the live draft path keeps its reserve.

## Decision: what a stopped turn stores

- **Stopped before the user's message was saved:** nothing. No message, no audit row. The stream ends `stopped` + `done`. The client puts the text back in the box and says so ("Stopped before your message was saved…").
- **Stopped after:** one short assistant notice, `notices.stopped` ("You stopped this reply before Kinnso finished. Nothing was approved, exported or published."). **No partial text, no evidence, no draft artifact**, even if a complete answer raced the stop. This keeps the thread continuous, which the existing failure contract requires, and it is honest about what happened.
- **Usage:** the tokens the provider reported before the abort are stored on the notice (`input_tokens`/`output_tokens`/`cost_usd`), so accounting stays complete. Nothing more is requested from the provider. Typically only input tokens are known at abort time; output is `null` (unknown), never `0`.
- **Audit:** the turn's single `assistant.run` row gets `stopped: true` (enumerated values only, as before).
- **Live drafts:** the live assistant settles its own action run when its budget ends (existing behaviour). If a draft run had already finished when the stop arrived, its run record stays as an unapproved accounting record; the chat shows the stopped notice and offers no artifact. Nothing is approved, exported or published.

## Client states

| Cancel answer | What the owner sees |
|---|---|
| `ended` | Thread re-read once. The stored "stopped" notice (or, if the reply finished first, the reply) appears. If the question was never saved it is back in the box, with a notice. |
| `pending` | "Stopping this reply…" with quiet re-checks (`STUDIO_STOP_RECHECK_MS`) until the notice appears. |
| failed (network, 4xx/5xx, no turn id) | The c962364c fallback: "Stopped. Kinnso may still finish this reply…" with quiet re-checks. |

A dropped connection that is **not** a Stop still leaves the turn durable, as before.

## Files

- `lib/studio/turn-cancel.ts` (new): channel, payload match, `cancellableBudget`, `requestStudioTurnCancel`.
- `lib/studio/turn-session.ts`: `listenForCancel()`; listeners detached when the session is destroyed.
- `lib/studio/orchestrator.ts`: `cancelSignal`, the `stopped` result, `persistStopped`.
- `app/api/studio/conversations/[conversationId]/messages/route.ts`: optional `turnId`, LISTEN before headers, cancellable budget, `stopped` stream event, audit flag.
- `app/api/studio/conversations/[conversationId]/messages/cancel/route.ts` (new).
- `lib/security/rate-limit.ts`: `studio_cancel` 120/h.
- `lib/studio/types.ts`, `lib/studio/client.ts`: `turnId`, `stopped` event, `onAccepted`, `cancelStudioTurn`, `newStudioTurnId`.
- `components/studio/studio-view.tsx`: Stop calls the endpoint; the re-check notice is now only the fallback.
- `lib/studio/copy.ts`: `notices.stopped`, `message.stopping`, `message.stoppedNotSaved` in en, zh-HK and zh-TW (approval wording uses 確認 per the 2026-10-26 glossary).

No schema change, so no migration and no `db:verify` run was needed.

## Verification

See the end of this file for exact output.

- Unit: `lib/studio/turn-cancel.test.ts` (channel/payload validation, budget composition, NOTIFY + lock poll, session LISTEN acts only for its own conversation and asker, listeners removed on release); `lib/studio/orchestrator.test.ts` "Stop" (nothing written before the user message; no partial or full answer stored; usage kept; classifier stop skips the answer; live draft artifact dropped; unstored notice reported honestly); `messages/route.test.ts` "Stop" (LISTEN before briefing, bad turn id 400, cancel aborts the provider budget and ends the stream `stopped`+`done`, lock released once, audit flag, LISTEN failure non-fatal); `messages/cancel/route.test.ts` (flag, body, auth, scope, viewer, rate limit, 200/202/503); `studio-view.test.tsx` (turn id sent and cancelled, stored notice shown, pending → stopping, Stop before headers is held until accepted, fallback when cancel fails).
- Integration (owned `postgres:16`, real session, real advisory lock, real LISTEN/NOTIFY across two connections): a held answer is stopped through the real cancel route; the stream ends with the notice and one `done`; `studio_messages` holds the user message and the notice only (partial text discarded, input tokens kept); the audit row has `stopped: true`; the lock is free and the next turn runs. A cancel for a different turn id is ignored (`202 pending`) and the running answer completes normally.

### Output (2026-12-11, Node 26, `npx -y pnpm@9.12.0`)

```
tsc --noEmit                                   exit 0 (pnpm -r typecheck clean)
eslint .                                       0 errors, 14 warnings (all pre-existing, none in changed files)
vitest run (root, excl. safe-media)            Test Files 3 failed | 592 passed (595); Tests 48 failed | 7249 passed (7297)
  failing files, all pre-existing localStorage failures unrelated to this change:
    components/scanning-page.test.tsx, components/visual/feedback.test.tsx, components/workspace/conversation-view.test.tsx
vitest run lib/evidence/safe-media.test.ts     62 passed
pnpm -r test                                   region 23, scoring 183, contracts 20, scan-engine 299 passed
vitest integration studio-resilience           4 passed (postgres:16 container)
next build                                     exit 0; ƒ /api/studio/conversations/[conversationId]/messages/cancel present
test:js-budget                                 all ok; /owner/[workspaceSlug]/conversation 256 / 300 KB
```

## Not done / open

- Hosted acceptance on Neon (direct endpoint LISTEN, pooler NOTIFY, `pg_locks` visibility for the application role) is not run.
- Rate-limit size for `studio_cancel` (120/h) is an assumption for Willy to confirm.
