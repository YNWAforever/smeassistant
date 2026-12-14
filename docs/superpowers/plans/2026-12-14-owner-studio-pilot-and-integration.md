# Owner Studio Eight-Owner Pilot and Integration Implementation Plan

> Superseded by `2026-12-14-owner-studio-clean-room-pilot.md` after the legacy provider run was quarantined.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the Owner Studio release gates, run a balanced eight-owner Hong Kong and Taiwan pilot, and select one evidence-backed integration slice without automatic publishing or unresolved spending.

**Architecture:** Treat the existing campaign, Studio, Tasks, delivery receipts, audit history and workbook as the measuring system. Release gates run first, then two recruitment waves, then an evidence review that permits one reversible integration slice. Operational evidence stays outside Git while code and test changes remain the only repository deliverables.

**Tech Stack:** Next.js 16, TypeScript, PostgreSQL, Neon Auth, Drizzle, Vercel, Vitest, Playwright, the existing pilot workbook, and the existing server-side campaign and spending flags.

**Spec:** `docs/superpowers/specs/2026-12-14-owner-studio-pilot-and-integration-design.md`

## Global Constraints

- Use the exact values from `STUDIO-CAMPAIGN-PILOT.md`, `STUDIO-PILOT-FIELD-GUIDE.md` and `docs/integration/DEPLOY.md`.
- Keep production UAT usage `unknown` until attributable matching provider evidence arrives.
- Never retry the unresolved UAT run to discover its outcome.
- Keep Eldage draft and `confirmed_at IS NULL`.
- Do not publish, message a customer or create an automatic external write.
- Keep outgoing mail, billing, live scans and scheduled work off during release rehearsal.
- Keep live model spending paused outside a separately approved bounded rehearsal or pilot session.
- Restrict guided campaigns to `STUDIO_CAMPAIGN_WORKSPACE_IDS`.
- Keep all personal data, owner text, contacts, raw chats, signed URLs and consent records outside Git.
- Keep all eight recruited owners in the denominator, including drop-outs.
- Stop on wrong-shop data, fabricated commercial claims, unauthorized activity, duplicate charging, unresolved provider cost, automatic external action or unexpected Chinese input loss.

## Review Focus

- **Blocked provider usage:** a user must see an unresolved state that cannot retry, settle or spend again.
- **Cross-account review access:** a returning or switched account must never retain visible approximate-sensitive draft text or an actionable export control.
- **Chinese software-keyboard input:** composition must not submit, lose or reorder goal, audience, booking or refinement text.
- **Stale commercial facts:** an expired, reconfirmed or cross-branch offer must not generate or deliver under the old revision.
- **Delivery and posting truth:** repeated exports must not charge twice and withdrawal must return posting status to unknown without a reminder.

## File Structure

### Existing code and test surfaces

- `e2e/acceptance/studio-campaign.spec.ts`: browser journeys, account/access checks, rollback and exact delivery behavior.
- `components/studio/campaign-review.tsx`: review focus, concealment and member revalidation.
- `components/studio/draft-session.tsx`: returning-tab identity and campaign-capability revalidation.
- `app/api/studio/conversations/route.ts`: HEAD capability signal and workspace authorization.
- `components/workspace/action-detail/editor-actions.ts`: exact-version approval, delivery, reminder and recovery behavior.
- `docs/integration/DEPLOY.md`: protected rehearsal, rollback and release procedure.
- `docs/implementation/owner-platform-v1/STUDIO-CAMPAIGN-PILOT.md`: recruitment, study procedure and thresholds.
- `docs/implementation/owner-platform-v1/STUDIO-PILOT-FIELD-GUIDE.md`: consent, phone checklist and wave order.
- `docs/operations/campaign-recovery.md`: unknown-usage evidence and settlement procedure.

### New integration slice

The concrete files remain unset until the study selects a theme. The integration task in this plan first adds an ADR that names the selected source, action, identity, scopes, audit data, kill switch and owner-visible confirmation. A separate implementation plan follows after that design is approved.

### Restricted study records

Create these outside Git after release approval:

- `pilot-<study-id>.xlsx`: an access-restricted copy of `Studio-campaign-pilot.xlsx`
- `rehearsal-<version>-<date>.md`: release evidence keyed only by study codes and aliases
- `integration-evidence-<date>.md`: ranked observations without owner text or identifiers

## Task 1: Close the Existing Release Candidate

**Files:**
- Verify: `docs/integration/DEPLOY.md`
- Verify: `docs/implementation/owner-platform-v1/STUDIO-PILOT-FIELD-GUIDE.md`
- Modify when a gate fails: the owning code and test files named in Review Focus

**Interfaces:**
- Consumes: PR #228 candidate `c3d90e10` or a later reviewed descendant.
- Produces: a private gate record with `release_candidate`, `gate_status` and a list of unresolved blockers.

- [x] Confirm the local, CI and protected preview results from the final candidate. Expected: typecheck, lint, unit, integration, Kinnso acceptance, merchant acceptance and protected cohort checks all pass.
- [x] Read back the unresolved production UAT operation in the isolated operator environment. Expected: state `failed`, usage `unknown`, one attempt and no recorded cost.
- [x] Record `gate_status=blocked` while no attributable provider record exists.
- [ ] Obtain a provider usage export or explicit no-charge rejection that identifies the exact run session, model and one attempt. Expected: one attributable record.
- [x] If no matching record exists, keep the task open and stop the implementation sequence. Do not retry the run or settle by inference.
- [ ] With matching evidence, run the offline recovery command from `campaign-recovery.md` on the exact workspace and run. Expected: one controlled settlement, no model call and preserved delivery history.
- [ ] Re-read the run and confirm the measured or rejected-unbilled disposition. Expected: known usage and no second attempt.
- [x] Read Eldage back. Expected: status `draft`, price `188`, `confirmed_at IS NULL`. No confirmation or publication is allowed.
- [x] Save the redacted gate result outside Git.
- [ ] Commit any code or test fix made during this task with `fix(studio): close pilot release blocker`.

## Task 2: Run the Bounded Live Rehearsal

**Files:**
- Verify: `components/workspace/action-detail/editor-actions.ts`
- Verify: `e2e/acceptance/studio-campaign.spec.ts`
- Verify: `docs/integration/DEPLOY.md`
- Modify when a gate fails: the owning code and test files named in Review Focus

**Interfaces:**
- Consumes: Task 1's released gate record and a separate approval for the bounded live-model rehearsal.
- Produces: a private rehearsal record containing provider sessions, request counts, version IDs, delivery counts and gate sign-off.

- [ ] Recheck the current model rates and the existing preview's 20-attempt non-renewing reservation.
- [ ] Keep the preview pointed at the isolated rehearsal database and Auth target.
- [ ] Enable only the bounded preview model allowance. Expected: live production generation remains paused.
- [ ] Run one HK$88 Google Business generation and one revision.
- [ ] Run one NT$180 Instagram generation and one revision.
- [ ] Reload each conversation and compare the selected version with the approved offer revision, branch, price, dates, terms and booking instruction. Expected: exact agreement.
- [ ] Run the focused acceptance scenarios for an offer reconfirmed before submission, an expired offer, a change during generation and a competing edit. Expected: the server refuses stale work and the newer or refreshed facts remain current.
- [ ] Approve each exact version. Expected: pending usage remains zero.
- [ ] For Hong Kong, copy twice, then download.
- [ ] For Taiwan, download twice, then copy.
- [ ] Confirm a first-click copy after a download matches the approved body.
- [ ] Confirm each export sequence counts once and only once.
- [ ] Exercise posting unknown, Later, Not yet, a manual report and withdrawal. Expected: no automatic publication, no duplicate reminder and no extra usage.
- [ ] Confirm each provider attempt has a request ID or an attributable session and a known delivery disposition.
- [ ] Disable the bounded allowance immediately after the rehearsal.
- [ ] Save the redacted gate result outside Git.
- [ ] Commit any fix made during this task with `fix(studio): close live rehearsal finding`.

## Task 3: Complete Hosted Access and Phone Gates

**Files:**
- Verify: `components/studio/campaign-review.tsx`
- Verify: `components/studio/draft-session.tsx`
- Verify: `app/api/studio/conversations/route.ts`
- Verify: `e2e/acceptance/studio-campaign.spec.ts`
- Modify when a gate fails: the owning focus, access or input component and its regression test

**Interfaces:**
- Consumes: Tasks 1 and 2 release records.
- Produces: private revocation and device records with `iphone_safari`, `android_chrome`, `locale`, `ime` and `result`.

- [ ] Open an approved review with the owner account.
- [ ] Switch accounts in a second tab. Expected: returning focus revalidates the old member, clears the review and blocks export before any clipboard write.
- [ ] Revoke a shared editor while review remains open. Expected: the next read or write fails with `404` and content clears.
- [ ] Verify a saved mismatched location link resolves to the authorized branch or stops without exposing the other branch.
- [ ] Run the physical iPhone Safari checklist in `zh-HK` and `zh-TW`.
- [ ] Run the physical Android Chrome checklist in `zh-HK` and `zh-TW`.
- [ ] Run `components/studio/campaign-review.test.tsx`, `components/studio/draft-session.test.tsx`, `app/api/studio/conversations/route.test.ts` and the scoped manager access cases. Expected: all pass without retries.
- [ ] For each device, type with the software keyboard open, choose Chinese candidates, backspace, commit, edit punctuation, dismiss the keyboard, reopen it and reload.
- [ ] Verify composition never triggers submission and the goal, audience, booking and refinement text remain exact.
- [ ] Verify review Close returns focus and keeps the approved version available.
- [ ] Save only the redacted device and IME outcome outside Git.
- [ ] Commit any fix made during this task with `fix(studio): close access or phone gate`.

## Task 4: Release the Restricted Cohort

**Files:**
- Verify: `docs/integration/DEPLOY.md`
- Verify: Vercel Production environment names and booleans without printing secret values
- Modify only if release evidence requires it: the owning code and tests

**Interfaces:**
- Consumes: Tasks 1 to 3 with every gate `passed`.
- Produces: a deployed candidate and a private approved workspace list.

- [ ] Confirm no stop condition is open and Tasks 1 to 3 are signed off.
- [ ] Merge the tested candidate and verify the production deployment points to that revision.
- [ ] Set `STUDIO_CAMPAIGN_WORKSPACE_IDS` to the approved eight workspaces only.
- [ ] Enable the guided campaign for those workspaces while keeping the general production default hidden.
- [ ] Verify approved workspaces reach application authentication and unlisted or malformed workspaces return `404`.
- [ ] Verify outgoing mail, billing, live scans, automatic publishing and scheduled work remain off.
- [ ] Record the production revision and rollback command outside Git.
- [ ] Commit any release configuration or documentation change with `chore(studio): release restricted pilot cohort`.

## Task 5: Run the First Wave

**Files:**
- External: access-restricted copy of `Studio-campaign-pilot.xlsx`
- External: approved consent record
- Verify: the released production candidate

**Interfaces:**
- Consumes: HK-01, TW-02, the approved consent scripts and the assigned test order.
- Produces: two first-session rows and one wave-gate decision.

- [ ] Confirm each owner has one genuine offer due within two weeks, a comparable prior example, a branch, booking channel and two observation windows.
- [ ] Record consent before observation. Do not copy owner contact details or raw text into Git.
- [ ] Run HK-01 in the assigned ordinary-first order.
- [ ] Run TW-02 in the assigned guided-first order.
- [ ] Time both conditions to usable copy and record coaching, corrections and failures separately.
- [ ] Complete approval and one first delivery for the exact chosen version.
- [ ] Record posting status as unknown until the owner explicitly reports where and when the output was used.
- [ ] Run the first outcome follow-up and capture the owner's repeat, change or stop decision.
- [ ] Hold the wave gate. Expected: `expand`, `correct` or `stop`.
- [ ] If `correct`, keep Wave 2 closed, fix one evidenced blocker and repeat the affected gate.
- [ ] Save the redacted wave decision outside Git.
- [ ] Commit only product or test corrections with `fix(studio): resolve first-wave blocker`.

## Task 6: Run the Remaining Six Owners

**Files:**
- External: the same restricted workbook
- External: approved consent and outcome records
- Verify: production campaign, Tasks, exports, reports and history

**Interfaces:**
- Consumes: Task 5's `expand` decision.
- Produces: eight owner rows, two complete business cycles where available and a study decision.

- [ ] Recruit HK-02, HK-03, HK-04, TW-01, TW-03 and TW-04 using the field guide's balanced order.
- [ ] Run the first session for each owner using the same released revision and equivalent offers.
- [ ] Complete the first outcome follow-up for every owner still participating.
- [ ] Before each second-cycle prompt, timestamp any independent new task.
- [ ] Exclude assignments, retries, revisions, repeat exports and posting-check replies from independent repeat use.
- [ ] Complete the second outcome follow-up and repeat-intent decision.
- [ ] Keep drop-outs in the denominator and record the stop reason.
- [ ] Read back approvals, deliveries, usage, posting reports, withdrawals and published history. Expected: no duplicate charge or automatic publish.
- [ ] Rank the three study thresholds by market and combined cohort.
- [ ] Produce `continue`, `correct`, `stop` and `integration-themes` decisions.
- [ ] Save the restricted decision record outside Git.

## Task 7: Choose and Design the First Integration Slice

**Files:**
- Create: `docs/superpowers/specs/2026-12-14-owner-studio-integration-slice-design.md`
- External: `integration-evidence-<date>.md`

**Interfaces:**
- Consumes: Task 6's ranked thresholds and integration themes.
- Produces: an approved design naming one reversible integration slice and its exact owner-visible flow.

- [ ] Score KinnsoOS identity/context, external business data, skills/MCP and personal-agent distribution for frequency, severity, market breadth, safety and repeat-completion impact.
- [ ] Select no more than two themes and one vertical slice.
- [ ] Write the slice's authenticated trigger, minimum source data, explicit confirmation, external action boundary, audit event, kill switch, failure behavior and rollback.
- [ ] Define one measurable comparison against the pilot findings.
- [ ] Obtain separate approval for the integration design.
- [ ] Stop here until that approval exists. Broader integration implementation requires its own plan.

## Verification Gates

Run these commands before releasing code changes:

```powershell
npm exec tsc --noEmit
npm exec eslint .
$env:CONVERSATION_STUDIO_ENABLED = 'true'
$env:SME_TEST_WEBPACK = '1'
npm exec playwright test --config playwright.acceptance.config.ts e2e/acceptance/studio-campaign.spec.ts
```

Expected:

- TypeScript exits `0`
- ESLint exits `0`
- Campaign acceptance exits `0`
- CI's `Kinnso enabled acceptance` and `verify` jobs complete successfully
- Protected preview safety and cohort probes pass

## Release Handoff

The implementation is complete only when Tasks 1 to 4 have a private signed release record, Tasks 5 and 6 have the complete workbook, and Task 7 has an approved one-slice design. A code deployment without those records is an engineering preview, not a completed pilot.
