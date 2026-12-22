# Owner Studio Clean-Room Pilot and Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quarantine the unresolved legacy UAT run, run the eight-owner study through a dedicated attributable provider identity, and design one KinnsoOS identity/context integration after the first wave.

**Architecture:** Keep the legacy unresolved operation isolated. Create a dedicated OpenCode service account and key, enforce the existing US$1 preview reservation and require durable request attribution before each dispatch. Reuse the existing accepted Owner Studio code, isolated Neon database and study materials. Defer all integrations except KinnsoOS identity and context until after the two-owner wave.

**Tech Stack:** Next.js 16, TypeScript, PostgreSQL, Neon Auth, Drizzle, Vercel Preview, OpenCode Go, Vitest, Playwright and the existing pilot workbook.

**Spec:** `docs/superpowers/specs/2026-12-14-owner-studio-clean-room-pilot-design.md`

## Global Constraints

- Keep the legacy production UAT run failed with usage `unknown`.
- Treat the legacy run as quarantined and exclude it from clean-room accounting.
- Never retry or settle the legacy run from absence, timestamps or aggregate usage.
- Keep Eldage draft with `confirmed_at IS NULL`.
- Use a dedicated `SMEAssistant-Pilot` OpenCode service identity.
- Use a non-renewing US$1 application allowance and five-cent per-attempt reservations.
- Allow at most 20 attempts.
- Use model `deepseek-v4.1-flash`.
- Require a durable provider request ID for every dispatched attempt.
- Keep production AI paused outside separately approved pilot sessions.
- Keep automatic top-up, publishing, customer messaging, billing, live scans and scheduled work off.
- Restrict guided campaigns to `STUDIO_CAMPAIGN_WORKSPACE_IDS`.
- Keep personal data, owner text, contacts, raw chats, credentials and consent records outside Git.
- Permit only KinnsoOS identity and context integration in this milestone.

## Review Focus

- Unknown provider attribution must pause the next dispatch rather than becoming an inferred zero.
- Legacy UAT data must never enter clean-room budget counters or reports.
- Cross-account review access must clear sensitive content and block export.
- Chinese software-keyboard composition must preserve goal, audience, booking and refinement text.
- Reused confirmed offers must preserve exact price, dates, terms and branch.
- Repeat exports must not charge twice and report withdrawal must restore unknown status.

## File Structure

- `lib/budgets/preview-ai.ts`: non-renewing reservation and deployment boundary.
- `lib/workspace/provider-attempt.ts`: attempt creation before network dispatch.
- `lib/workspace/provider-usage.ts`: request attribution and settlement state.
- `lib/llm.ts`: OpenCode session and request-ID capture.
- `components/studio/campaign-review.tsx`: review concealment and return-access checks.
- `components/studio/draft-session.tsx`: returning-tab identity and capability refresh.
- `e2e/acceptance/studio-campaign.spec.ts`: two-market, access, phone-layout and rollback coverage.
- `docs/integration/DEPLOY.md`: protected preview and spending procedure.
- `docs/implementation/owner-platform-v1/STUDIO-CAMPAIGN-PILOT.md`: study procedure.
- `docs/implementation/owner-platform-v1/STUDIO-PILOT-FIELD-GUIDE.md`: consent, phones and wave order.

The KinnsoOS design file is created after the first wave:

- Create: `docs/superpowers/specs/2026-12-14-kinnsoos-owner-context-integration-design.md`

## Task 1: Quarantine the Legacy Operation

**Files:**
- Verify: `docs/integration/DEPLOY.md`
- Verify: `docs/operations/campaign-recovery.md`
- Create outside Git: private clean-room gate record

**Interfaces:**
- Consumes: PR #228 release candidate and the legacy production UAT record.
- Produces: `legacy_status=quarantined`, `clean_room_accounting_excludes_legacy=true`.

- [x] Confirm the final candidate's typecheck, lint, unit, integration, Kinnso acceptance, merchant acceptance and protected cohort checks.
- [x] Re-read the legacy production UAT record. Expected: `failed`, one attempt, usage `unknown`, no recorded cost.
- [x] Re-read Eldage. Expected: draft, HK$188, `confirmed_at IS NULL`.
- [x] Record the legacy run as quarantined and excluded from clean-room accounting.
- [x] Verify no retry, settlement, support message or provider call was made for the legacy run.
- [x] Save the redacted quarantine decision outside Git.
- [x] Commit any documentation correction with `docs(studio): quarantine legacy UAT run`.

## Task 2: Provision the Dedicated Provider Identity

**Files:**
- Verify: `docs/operations/smeassistant-pilot-provisioning.md`
- Verify: `lib/budgets/preview-ai.ts`
- Verify: `lib/llm.ts`
- Verify: `lib/workspace/provider-attempt.ts`
- Modify if a probe fails: the owning budget or provider-attribution test

**Interfaces:**
- Consumes: the approved clean-room boundary.
- Produces: a service account named `SMEAssistant-Pilot`, a scoped key held outside Git, and a private provider identity identifier.

- [ ] Follow `docs/operations/smeassistant-pilot-provisioning.md` exactly.
- [ ] Create the OpenCode service account `SMEAssistant-Pilot`.
- [ ] Create one 30-day `Models only` key named `SMEAssistant-Pilot Preview`.
- [ ] Add only `OPENCODE_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL` as branch-scoped Preview variables.
- [ ] Configure the `SMEAssistant-Pilot` US$1 all-spend policy and restrict model access to DeepSeek V4.1 Flash 1017.
- [ ] Confirm Use balance and automatic top-up are off.
- [ ] Verify the model-list endpoint returns `200` without running inference.
- [ ] Confirm the new request is attributed to `SMEAssistant-Pilot` and differs from the legacy key fingerprint.
- [ ] Save only the provider identity alias and key fingerprint outside Git.
- [ ] Commit code or tests only if isolation probes find a defect.

## Task 3: Configure the Isolated Rehearsal

**Files:**
- Verify: `lib/budgets/preview-ai.ts`
- Verify: `lib/llm-preview-budget.test.ts`
- Verify: Vercel Preview environment names and booleans without printing values

**Interfaces:**
- Consumes: Task 2's key and the isolated Neon rehearsal database.
- Produces: a preview with `budget=US$1`, `attempts=20`, `reservation=US$0.05` and all general service pauses active.

- [ ] Set `STUDIO_PREVIEW_AI_BUDGET_ID` to a new opaque clean-room identifier.
- [ ] Confirm the counter is empty.
- [ ] Set the clean-room key only for Vercel Preview.
- [ ] Confirm database and Auth still point to the isolated rehearsal target.
- [ ] Confirm AI, mail and scans are paused, publishing and billing are off and the cohort contains only the two practice workspaces.
- [ ] Run the budget unit tests. Expected: invalid or missing counters fail closed and attempts cannot exceed 20.
- [ ] Run the protected preview safety and cohort probes. Expected: all pass.
- [ ] Commit any code or test fix with `fix(studio): harden clean-room provider boundary`.

## Task 4: Run the Bounded Live Rehearsal

**Files:**
- Verify: `e2e/acceptance/studio-campaign.spec.ts`
- Verify: `lib/llm-outcome.test.ts`
- Verify: `lib/workspace/provider-usage.test.ts`
- Modify if a probe fails: the owning attribution or recovery test

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces: one attributed HK creation and revision, one attributed Taiwan creation and revision, and a clean-room gate result.

- [ ] Enable AI only on the isolated preview.
- [ ] Run the HK$88 Google Business generation and one revision.
- [ ] Run the NT$180 Instagram generation and one revision.
- [ ] Confirm each dispatched request has a provider request ID and known settlement before continuing.
- [ ] Confirm the budget records no more than four attempts.
- [ ] Reload each conversation and compare the selected body with branch, price, dates, terms and booking instruction.
- [ ] Approve each exact version and confirm pending delivery usage is zero.
- [ ] For Hong Kong, download then copy and confirm first-click clipboard equality.
- [ ] For Taiwan, copy then download and confirm file equality.
- [ ] Confirm each approved version counts once across repeated exports.
- [ ] Exercise unknown posting, report and withdrawal.
- [ ] Simulate a missing provider request ID in a fixture. Expected: dispatch pauses and `provider_usage_pending` remains visible.
- [ ] Disable AI immediately after the rehearsal.
- [ ] Save the redacted provider and delivery references outside Git.
- [ ] Commit any fix with `fix(studio): close clean-room rehearsal finding`.

## Task 5: Complete Access and Phone Gates

**Files:**
- Verify: `components/studio/campaign-review.tsx`
- Verify: `components/studio/draft-session.tsx`
- Verify: `app/api/studio/conversations/route.ts`
- Verify: the physical-phone checklist in `STUDIO-PILOT-FIELD-GUIDE.md`

**Interfaces:**
- Consumes: Task 4's clean-room rehearsal record.
- Produces: private revocation and device records keyed by locale and IME.

- [ ] Switch accounts with an open review. Expected: access revalidates, content clears and clipboard stays unchanged.
- [ ] Revoke a shared editor. Expected: `404`, no retry and cleared review.
- [ ] Run physical iPhone Safari checks in `zh-HK` and `zh-TW`.
- [ ] Run physical Android Chrome checks in `zh-HK` and `zh-TW`.
- [ ] Verify composition, candidate selection, backspace, punctuation, mixed Latin text, keyboard dismissal and reload.
- [ ] Verify review Close restores focus.
- [ ] Save the redacted device results outside Git.
- [ ] Commit any fix with `fix(studio): close clean-room access or phone gate`.

## Task 6: Release and Run the Two-Owner Wave

**Files:**
- External: restricted pilot workbook and consent record
- Verify: the released candidate and approved eight-workspace list

**Interfaces:**
- Consumes: Tasks 1 to 5 with every gate passed.
- Produces: HK-01 and TW-02 first-session rows plus one wave decision.

- [ ] Confirm no clean-room stop condition is open.
- [ ] Release the tested candidate with campaigns limited to pilot workspaces.
- [ ] Verify production AI remains off outside an explicit owner session.
- [ ] Obtain consent for HK-01 and TW-02.
- [ ] Run the assigned ordinary-first and guided-first order.
- [ ] Record time, coaching, factual corrections, provider IDs, delivery usage and posting status.
- [ ] Complete both first outcome checks.
- [ ] Produce `expand`, `correct` or `stop`.
- [ ] Save the wave record outside Git.

## Task 7: Design the KinnsoOS Identity and Context Slice

**Files:**
- Create: `docs/superpowers/specs/2026-12-14-kinnsoos-owner-context-integration-design.md`

**Interfaces:**
- Consumes: Task 6's evidence and wave decision.
- Produces: one approved reversible identity/context design.

- [ ] Identify the repeated authentication or context-filling friction observed by HK-01 and TW-02.
- [ ] Define shared identity, workspace, location, offer, version and result interfaces.
- [ ] Define explicit confirmation, audit provenance, server-side scope checks and rollback.
- [ ] Exclude skills, MCP, external writes and new data sources.
- [ ] Obtain approval before implementation.

## Task 8: Run the Remaining Six Owners

**Files:**
- External: the same restricted workbook and consent records

**Interfaces:**
- Consumes: Task 6's `expand` decision and Task 7's approved slice boundary.
- Produces: eight-owner study decision and integration priority.

- [ ] Recruit HK-02, HK-03, HK-04, TW-01, TW-03 and TW-04.
- [ ] Run both sessions in the assigned balanced order.
- [ ] Complete both business cycles and retain drop-outs in the denominator.
- [ ] Verify no duplicate usage, automatic publish or unresolved new provider attempt.
- [ ] Apply the 5-of-8, 4-of-8 and 3-of-8 thresholds.
- [ ] Decide whether to implement the approved KinnsoOS slice.
- [ ] Save the final study record outside Git.

## Verification Gates

```powershell
npm exec tsc --noEmit
npm exec eslint .
npm exec vitest run lib/llm-preview-budget.test.ts lib/llm-outcome.test.ts lib/workspace/provider-usage.test.ts components/studio/campaign-review.test.tsx components/studio/draft-session.test.tsx
$env:CONVERSATION_STUDIO_ENABLED = 'true'
$env:SME_TEST_WEBPACK = '1'
npm exec playwright test --config playwright.acceptance.config.ts e2e/acceptance/studio-campaign.spec.ts
```

## Release Handoff

No owner invitation may occur until Tasks 1 to 5 are signed. The legacy UAT stays quarantined throughout. Only KinnsoOS identity and context may enter implementation after the two-owner wave.
