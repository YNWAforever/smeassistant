# Owner Studio Pilot Release and Browser Acceptance Evidence

**Date:** 16 December 2026

**Branch:** `codex/studio-pilot-ai-attribution`, based on `aae66c21`

**Reliability commits:** `02c0fb6a` through `fd501c13`, followed by browser acceptance commit `1ef63396` and this evidence commit.

## Local checks

| Check | Result |
| --- | --- |
| Root TypeScript after browser stabilization | Passed |
| Reliability PostgreSQL integration (`studio-pilot-ai.integration.test.ts`, `neon-pilot-ai-ledger.integration.test.ts`) | 7 tests passed across 2 files |
| Campaign PostgreSQL integration (`studio-campaign.integration.test.ts`) | 51 tests passed |
| Focused unit/component regression (`pilot-ai-copy.test.ts`, `orchestrator.test.ts`, `campaign-brief.test.tsx`, `campaign-card.test.tsx`) | 98 tests passed across 4 files |
| Isolated branch focused regression | 587 tests passed across 22 files |
| Full local Chromium campaign acceptance (`e2e/acceptance/studio-campaign.spec.ts`) | 25 passed in 11.9 minutes |

## Browser stabilization

- The second-tab case now opens the second offer tab before filling the first brief, so the first page keeps its draft through tab creation. The case passed in isolation in 1.3 minutes.
- The rollback case now warms the exact authenticated pages and API paths after the campaign-disabled server restart, then allows 60 seconds for the cold task page. The case passed in isolation in 2.5 minutes.
- The new accounting-pending case intercepts a `503 ai_accounting_pending` response, asserts the localized notice, checks that the filled goal and booking instruction remain, confirms no Retry button and checks that no draft or model request was created. The case passed in isolation in 54.5 seconds.

The local browser suite runs with pilot mode inactive because its fake model is not the OpenCode endpoint. Strict pilot admission, reservation, settlement and blocked retry behavior are covered by the PostgreSQL integration and focused unit suites. No live model request ran.

## Release boundary

The isolated branch contains no follow-through code or migration `0025_studio_campaign_followthrough.sql`. It has not been pushed, deployed or connected to a hosted baseline in this evidence pass.

The next actions are approval-gated: push `HEAD` to remote `codex/studio-reliability-pilot`, verify CI and the protected Preview while AI remains paused, then separately approve recording the paused baseline.
