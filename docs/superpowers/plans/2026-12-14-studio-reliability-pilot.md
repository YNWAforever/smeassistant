# Guided Campaign Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal** — Recover verified usage safely and prepare a staged eight-owner pilot.
**Architecture** — Keep the existing server-side action lock and late provider settlement. Add an offline operator command, private aggregate reporting and owner recovery controls.
**Tech Stack** — TypeScript, PostgreSQL, Next.js, Vitest and Playwright.
**Spec** — [Approved design](../specs/2026-12-14-studio-reliability-pilot-design.md)

## Global Constraints

Keep unknown costs unknown. No live retry, operator access from merchant screens, changes to publication, or participant records in source control. Test first and commit by scope after checks.

## Review Focus

- Incomplete or unmatched evidence keeps generation locked.
- Concurrent settlement must never charge twice.
- An owner can reopen a saved version while generation stays blocked.
- A provider transport retry is distinct from length correction.
- Disabled campaigns must leave existing Tasks accessible.

## 1. Incident triage

- [ ] Inspect the failed run, matching attempt, available reference and saved versions using read-only queries. Document prerequisites and stop conditions in docs/operations/campaign-recovery.md.
- [ ] Confirm the provider record before considering settlement. Preserve the block if attribution is impossible.

## 2. Verified recovery

- [ ] Exercise invalid signatures, mismatched identity, duplicate submissions, terminal state, reported counts and verified rejection in lib/operations/campaign-recovery.test.ts and database tests.
- [ ] Implement a dry-run by default with a trusted signed attestation in scripts/ops/campaign-recovery.ts and lib/operations/campaign-recovery.ts. Bind exact workspace, run, attempt, operator and evidence. Lock rows and update usage and audit together. A second run must be a no-op or refused.
- [ ] Check independent late reports, retained blocking and owner-controlled retry in an isolated database.

## 3. Owner recovery

- [ ] Reproduce pending and settled cases in components/studio/campaign-card.test.tsx. Update campaign-card.tsx and lib/copy-studio-campaign.ts for three locales.
- [ ] Verify checking status never submits and existing work is reachable.

## 4. Length correction

- [ ] Cover recovery, repeated overrun, missing usage and transport retries in lib/workspace/runs.test.ts.
- [ ] Pass numeric metadata from lib/workspace/runs.ts into lib/repositories/artifacts.ts. Record actual correction dispatch and outcome on the terminal run audit event. Verify no submitted or generated text enters metadata.

## 5. Operator dashboard

- [ ] Test the operator guard, redaction, empty data and failed queries. Add app/[locale]/ops/campaigns/page.tsx and lib/repositories/campaign-reliability.ts with a link in the operator navigation.
- [ ] Check run totals, attempts, corrections, failures, outstanding usage, p95 latency and complete versus partial cost against fixture rows.

## 6. Mobile

- [ ] Exercise the guided brief and refinement in browser fixtures at phone width. Document iPhone and Android keyboard and Chinese composition checks in the pilot release checklist.
- [ ] Record actual devices and results only after physical testing.

## 7. Rollback

- [ ] Run a separate disabled-process test with disposable data. Confirm hidden entry, refusal of new work, preserved history and existing task access. Use e2e/acceptance/studio-campaign.spec.ts and the protected rehearsal procedure in docs/integration/DEPLOY.md.
- [ ] Retain a separate gate for a real protected deployment switch. Never change the live pilot flag to simulate it.

## 8. Onboarding

- [ ] Prepare bilingual consent and facilitator materials in docs/implementation/owner-platform-v1. Check four HK and four Taiwan slots, balanced order, two observation cycles and 5/4/3 thresholds.
- [ ] Check the blank workbook and keep any private copy outside the repo. Invite no owners while a stop condition is active.
