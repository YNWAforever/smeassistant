# Studio usage and cost telemetry (read-only)

`pnpm ops:studio-usage` prints a JSON report over the persisted Conversation Studio rows. It is the operational view of usage, latency and AI spend; it is **not** a product page.

## Privacy and safety

- Read-only: the script opens a `READ ONLY` transaction and only runs `SELECT`s.
- It never selects message `content` or the readable text inside `parts`. The only part kind it inspects is `warning`, to count failed turns. Workspace ids are optional scope, never printed with secrets.
- Requires the operator `DATABASE_URL` in the environment. Missing URL exits with code 2; a failed query exits 1 with a short message (no SQL, no connection details).

## Command

```powershell
# Last 30 days, all workspaces
pnpm ops:studio-usage

# One workspace, last 7 days
pnpm ops:studio-usage --days 7 --workspace-id <workspace-uuid>

# Fail a scheduled check when spend or p95 latency crosses a budget
pnpm ops:studio-usage --days 30 --max-cost-usd 25 --max-p95-ms 5000
```

Options: `--days` (1–365, default 30), `--workspace-id` (UUID), `--max-cost-usd`, `--max-p95-ms`, `--help`.

Exit codes: `0` report printed and no budget breached; `1` query failed; `2` `DATABASE_URL` missing or invalid arguments; `3` report printed but a budget was breached.

## Budget alerts

`--max-cost-usd` and `--max-p95-ms` add a `budgets` block to the report and make the command exit `3` when a threshold is crossed:

```json
"budgets": {
  "maxCostUsd": 25,
  "maxP95LatencyMs": 5000,
  "breaches": ["cost"]
}
```

- Cost breaches when `totals.costUsd` is strictly greater than the threshold.
- Latency breaches when `latencyMs.p95` exists and is strictly greater than the threshold. A window with no adjacent assistant turns has no p95 and cannot breach.
- Thresholds are optional and independent; with neither set the block is `{ "maxCostUsd": null, "maxP95LatencyMs": null, "breaches": [] }`.
- Intended use is a scheduled operator job (not the web runtime): run the command, keep the JSON for the record, and alert on exit code `3`.


## Runtime turn signals (P19.3)

The messages route emits two content-free structured lines for signals the read-only report cannot derive from stored rows. They are runtime logs, not database rows, and contain no conversation id, workspace id, message text, answer, evidence label or client address.

```text
[api/studio/messages] refused { category: "conversation_busy", waitedMs }
[api/studio/messages] turn    { outcome, firstEventMs, completionMs, disconnected, code? }
```

| Field | Meaning |
|---|---|
| `refused.category` | `conversation_busy`: a same-conversation contender lost the session race and was answered 409 before any dispatch. |
| `refused.waitedMs` | POST entry to the refusal response. |
| `turn.outcome` | `answered` (streamed and persisted), `persisted` (written but the delivery deadline closed first), `failed` (nothing written). |
| `turn.firstEventMs` | POST entry to the first streamed SSE event, or `null` when no event was delivered. |
| `turn.completionMs` | POST entry to the turn's finally block. |
| `turn.disconnected` | The client cancelled the stream before delivery ended. The durable turn still completes. |
| `turn.code` | Enumerated failure code, present only when `outcome` is `failed`. |

- `firstEventMs` is stream start (status frame), **not** model time and **not** the same metric as `latencyMs` (stored user→assistant adjacency); do not compare them.
- The pre-stream `503 unavailable` failure keeps its separate `failed { category: "turn_lock_unavailable" }` line, as do the other pre-stream categories.
- Aggregation is a log query (counts, percentiles over `turn.*`); there is no SQL export and no per-message dimension.
- No thresholds are set from these signals yet: P19.2 produced local fixture observations, not a production SLO.

## Metrics

| Field | Meaning |
|---|---|
| `totals.conversations` | distinct conversations with at least one message in the window |
| `totals.owners` | distinct conversation creators in the window |
| `totals.userMessages` / `assistantMessages` | persisted turns by role |
| `totals.failedTurns` | assistant turns carrying a warning with `code` `ai_unavailable` or `stream_interrupted`; successful assistant reminders such as `assistant_warning` are not failures |
| `totals.inputTokens` / `outputTokens` / `costUsd` | sums of reported values; `unknownCostMessages` counts assistant turns with a null cost |
| `latencyMs.samples/average/p50/p95` | assistant reply time after the preceding user turn in the same conversation, by `seq` adjacency |
| `byIntent` | persisted assistant `intent`, `chat` when null |
| `byModel` | persisted model id, `unknown` when null |
| `byDay` | UTC day series of user/assistant turns and cost |

## Caveats

- Latency is **turn adjacency**, not model time: it includes queueing and any pre-answer work between the stored user row and the stored assistant row. It is a service-level signal, not a provider benchmark.
- A conversation whose rows fall outside the window contributes only the rows inside it.
- Costs come from the stored `cost_usd`; an unreported cost stays visible via `unknownCostMessages` and is summed as zero.
- Days are UTC. A workspace timezone report is a follow-up if operators need local-day alignment.
- This is an operator command only; it does not export per-member or per-message usage.

## Verification

- `lib/operations/studio-usage.test.ts` covers argument parsing/bounds and budget evaluation (absent, equal, breached, no-p95 and both-breach cases).
- `test/integration/studio-usage.integration.test.ts` (owned PostgreSQL fixture, `NEON_INTEGRATION=1`) seeds two workspaces with adjacent turns, a warning part, tokens/costs and asserts scope, totals, latency, intents/models, daily series, the null-latency case and that no message text appears in the report.
