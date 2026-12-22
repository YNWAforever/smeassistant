# Owner Studio Pilot Release and Browser Acceptance Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stabilize the two failing local browser acceptance cases, verify the accounting-pending UI, and prepare the isolated reliability branch for a paused protected Preview release.

**Architecture:** Keep the production pilot reliability code at `fd501c13` unchanged unless a browser test exposes a real defect. Fix only the local Playwright fixture timing and add one intercepted-503 UI case. Release from the isolated branch `codex/studio-pilot-ai-attribution` by pushing its final HEAD to the remote branch name `codex/studio-reliability-pilot`, which owns the existing branch-scoped Vercel variables. Push, Preview deployment and hosted baseline remain separate approval gates.

**Tech Stack:** Next.js 16, React 19, Playwright, Vitest, PostgreSQL/Neon, Vercel Preview environment scoping and the existing local Docker acceptance harness.

**Spec:** `docs/superpowers/specs/2026-12-16-owner-studio-preview-ai-attribution-design.md`

**Predecessor plan:** `docs/superpowers/plans/2026-12-16-owner-studio-preview-ai-attribution.md`

## Global Constraints

- Work only in `C:\Users\laich\.codex\worktrees\studio-pilot-ai\smeassistant` on branch `codex/studio-pilot-ai-attribution`, based on `aae66c21`.
- Do not push the local source branch `codex/studio-reliability-pilot` from `C:\Users\laich\.codex\worktrees\gc\smeassistant`. That local branch contains follow-through commits and migration `0025` that belong outside this release.
- Do not push, deploy, record a hosted baseline or run live inference without separate explicit approval. Keep `AI_DRAFTS_PAUSED=true` until a bounded session is separately approved.
- Keep all pilot limits from the approved reliability design: US$1 non-renewing allowance, 20 attempts, US$0.05 per attempt, the existing budget row and no reset.
- Release only the ten isolated reliability commits plus browser-test stabilization commits. No follow-through code, migration, KinnsoOS integration, external data source, skills, MCP, publishing, outbound mail or billing enters this release.
- Keep private provider references, keys, owner details and observations out of Git and test output.

## Review Focus

1. **Second-tab form state.** Opening another route while a campaign brief is open must not reset or disable the saved brief after the test warms that route.
2. **Rollback after restart.** The disabled-campaign server must be fully warm for the exact task, conversation and API routes the rollback test uses before assertions begin.
3. **Accounting-pending UI.** A 503 `ai_accounting_pending` response must show the localized notice, show no Retry action, keep the filled brief values visible and create no draft, delivery or model call.
4. **Release branch identity.** The pushed commit must descend from the current remote `codex/studio-reliability-pilot` at `aae66c21` and must not contain migration `0025` or follow-through files.
5. **Preview scope.** The serving Preview must use the existing branch-scoped key and model settings, keep AI paused and expose no new provider path before the operator-approved baseline.

## Files

- Modify: `e2e/acceptance/studio-campaign.spec.ts` for route warming and the accounting-pending case.
- Modify: `test/e2e/environment.ts` only if a reusable route-warming method is needed for the rollback server restart.
- Create: `docs/superpowers/plans/2026-12-16-owner-studio-pilot-release-evidence.md` only after real test outcomes are known, or keep private evidence outside Git if it contains machine-specific details.
- No production application code is expected. If a browser test exposes a production defect, stop and record a ruling before changing application code.

---

### Task 1: Stabilize the second-tab browser case

**Files:**
- Modify: `e2e/acceptance/studio-campaign.spec.ts`
- Test: `e2e/acceptance/studio-campaign.spec.ts` case `HK · Primary · owner reconfirms the offer in a second tab during generation`

**Interfaces:**
- Consumes: `openHongKongBrief`, `holdDuringRun`, `waitForHydration` and `changeOffer` already defined in the acceptance spec.
- Produces: a reusable authenticated route-warming helper in the spec, or an equivalent route-warming mechanism that navigates the target route before filling the first page.

- [ ] **Step 1: Add route warming before the first brief edit**

Create a helper near `fillLunchBrief`:

```ts
async function warmRoutes(page: Page, paths: string[]): Promise<void> {
  const warm = await page.context().newPage();
  try {
    for (const path of paths) {
      await warm.goto(path, { waitUntil: "domcontentloaded", timeout: 90_000 });
      await waitForHydration(warm);
    }
  } finally {
    await warm.close();
  }
}
```

In the second-tab test, warm `/en/owner/${merchant.slug}/actions/new?mode=offer&location=primary` after seeding and signing in but before `fillLunchBrief` edits the brief. One concrete way is to add an optional `warm?: string[]` argument to `openHongKongBrief` that calls `warmRoutes` before `fillLunchBrief`. Keep the subsequent second tab open at the same route and assert the offer text is visible before calling `holdDuringRun`.

- [ ] **Step 2: Run the case and verify it fails before the fix**

Run:

```powershell
$env:CONVERSATION_STUDIO_ENABLED = 'true'
$env:SME_TEST_WEBPACK = '1'
npm exec playwright test --config playwright.acceptance.config.ts e2e/acceptance/studio-campaign.spec.ts --grep "owner reconfirms the offer in a second tab during generation"
```

Expected before the fix: FAIL with disabled **Prepare draft** or a `waitForRun` timeout, matching the observed failure on `aae66c21`.

- [ ] **Step 3: Implement the warming change and rerun**

Re-run the exact command. Expected: PASS. Confirm the first page still has the filled goal and booking instruction immediately before `holdDuringRun` clicks **Prepare draft**.

- [ ] **Step 4: Commit**

```powershell
git add e2e/acceptance/studio-campaign.spec.ts
git commit -m "test(studio): warm the second-tab acceptance route"
```

---

### Task 2: Stabilize the rollback browser case after server restart

**Files:**
- Modify: `e2e/acceptance/studio-campaign.spec.ts`
- Modify if needed: `test/e2e/environment.ts`
- Test: `e2e/acceptance/studio-campaign.spec.ts` case `flag-off rollback preserves campaign history and Tasks`

**Interfaces:**
- Consumes: `environment.restartWithCampaignDisabled()` from `test/e2e/environment.ts` and `warmRoutes` from Task 1.
- Produces: deterministic results for the same authenticated browser context after the campaign-disabled server restarts.

- [ ] **Step 1: Warm the exact post-restart pages and APIs**

After `await environment.restartWithCampaignDisabled()`, and before the first `page.request` or task navigation, open a temporary authenticated page in the same context and visit:

```text
/en/owner/<merchant.slug>?location=primary
/en/owner/<merchant.slug>/actions?location=primary
/en/owner/<merchant.slug>/conversation?new=1&ask=promote_offer&location=primary
<base><taskPath>?location=primary
```

Also warm the API paths used by the assertions with a GET or safe request where needed (`/api/workspaces/<workspaceId>/offers`, the promotions path for `lunch.offerId`, the run path from `runRequest`, and the copy-follow-up path from `reminder`). Treat a 400, 404, 405 or 409 as compile completion only. Fail the warmup on a network error, a 500 response or an unhandled timeout. Close the temporary page in `finally`.

Use the same authenticated browser context, not a new context, so the session cookie remains valid. If a reusable API warmup helper is cleaner, add `warm(paths: string[]): Promise<void>` to `AcceptanceEnvironment` and implement it with `fetch` against `app` with `redirect: "manual"`.

- [ ] **Step 2: Raise the post-restart assertion tolerance only where needed**

Give the post-restart task-page `#draft-content` assertion up to 60 seconds rather than the default 15 seconds. Keep the existing DB history equality and delivery assertions unchanged.

- [ ] **Step 3: Run the case in isolation and verify it passes**

Run:

```powershell
$env:CONVERSATION_STUDIO_ENABLED = 'true'
$env:SME_TEST_WEBPACK = '1'
npm exec playwright test --config playwright.acceptance.config.ts e2e/acceptance/studio-campaign.spec.ts --grep "flag-off rollback preserves campaign history and Tasks"
```

Expected: PASS with no `apiRequestContext.post` test-timeout failure and with the task draft body equal to `lunch.body`.

- [ ] **Step 4: Commit**

```powershell
git add e2e/acceptance/studio-campaign.spec.ts test/e2e/environment.ts
git commit -m "test(studio): warm rollback routes after restart"
```

---

### Task 3: Add the accounting-pending browser acceptance case

**Files:**
- Modify: `e2e/acceptance/studio-campaign.spec.ts`
- Test: new case in the existing `Owner Studio guided promotion` suite

**Interfaces:**
- Consumes: `openHongKongBrief`, `studioCampaignCopy`, `expectNoDraft` and `modelRequests`.
- Produces: browser proof that a 503 `ai_accounting_pending` response shows the localized notice, keeps the filled brief and does not offer a retry or create a draft.

- [ ] **Step 1: Write the failing case**

Add a test named `HK · Primary · accounting-pending notice keeps the saved brief and offers no retry`:

1. Call `openHongKongBrief(page, environment)` and retain `merchant`, `goal`, `prepare` and `brief`.
2. Record the current model request count.
3. Intercept only the promotions endpoint used by **Prepare draft** for this new brief and return:

```json
{ "status": 503, "json": { "error": "ai_accounting_pending" } }
```

4. Click **Prepare draft**.
5. Assert the brief shows `studioCampaignCopy.en.accountingPending`.
6. Assert the goal and booking instruction values remain in the brief.
7. Assert no button named `studioCampaignCopy.en.retry` is visible and the Prepare button is disabled while the notice is active.
8. Assert the intercepted endpoint was called once, the model request count is unchanged and `expectNoDraft(environment, merchant)` passes.

- [ ] **Step 2: Run the case**

Run:

```powershell
$env:CONVERSATION_STUDIO_ENABLED = 'true'
$env:SME_TEST_WEBPACK = '1'
npm exec playwright test --config playwright.acceptance.config.ts e2e/acceptance/studio-campaign.spec.ts --grep "accounting-pending notice keeps the saved brief"
```

Expected: PASS with the current `useCampaignSubmission` and `StudioCampaignBrief` behavior. If it fails, fix only the UI behavior described by the approved design and record a ruling in the private ledger before touching application code.

- [ ] **Step 3: Commit**

```powershell
git add e2e/acceptance/studio-campaign.spec.ts
git commit -m "test(studio): cover accounting-pending browser notice"
```

---

### Task 4: Run the complete browser and focused verification

**Files:**
- No source edits expected
- Evidence: `docs/superpowers/plans/2026-12-16-owner-studio-pilot-release-evidence.md` or a private file outside Git

**Interfaces:**
- Consumes: Tasks 1 through 3.
- Produces: a clean local verification record for the isolated branch.

- [ ] **Step 1: Run the full campaign acceptance spec**

Run:

```powershell
$env:CONVERSATION_STUDIO_ENABLED = 'true'
$env:SME_TEST_WEBPACK = '1'
npm exec playwright test --config playwright.acceptance.config.ts e2e/acceptance/studio-campaign.spec.ts
```

Expected: all included non-skipped tests pass with zero failures. Record exact counts for passed, skipped and failed. A skipped test that depends on an explicitly disabled flag is acceptable. Do not report green if any case failed.

- [ ] **Step 2: Run the focused TypeScript and regression checks**

Run:

```powershell
npm exec tsc --noEmit
npm exec vitest run lib/studio/pilot-ai-copy.test.ts lib/studio/orchestrator.test.ts components/studio/campaign-brief.test.tsx components/studio/campaign-card.test.tsx
```

Expected: PASS. The production pilot modules remain unchanged unless Task 3 exposed a real defect.

- [ ] **Step 3: Record evidence and commit only the evidence document, if created**

Include the commands, results, branch commit and note that the browser suite ran with pilot mode inactive. Do not include secrets, provider references, owner identifiers or raw fixture output.

---

### Task 5: Verify the isolated release candidate

**Files:**
- No source edits
- Evidence: private release checklist outside Git

**Interfaces:**
- Consumes: final isolated branch HEAD.
- Produces: a verified candidate ready for an approval-gated push.

- [ ] **Step 1: Verify branch ancestry and contents**

Run:

```powershell
git status --short
git merge-base --is-ancestor origin/codex/studio-reliability-pilot HEAD
git diff --name-only aae66c21..HEAD
git diff --name-only aae66c21..HEAD -- neon/migrations
```

Expected: clean status, successful ancestry check, no `neon/migrations` path and no follow-through-only files. Confirm migration `0025_studio_campaign_followthrough.sql` is absent.

- [ ] **Step 2: Record the exact candidate commit**

Record `git rev-parse HEAD` and the ten prior reliability commits. Do not push in this task.

---

### Task 6: Approval-gated push to the Preview branch

**Gate:** Require explicit user approval for the push. This task changes the remote branch and may trigger a Vercel Preview build.

**Files:**
- No source edits
- Remote ref: `origin/codex/studio-reliability-pilot`

**Interfaces:**
- Consumes: verified candidate HEAD from Task 5.
- Produces: remote branch containing only the reliability work.

- [ ] **Step 1: Confirm remote state and fast-forward relationship**

Run:

```powershell
git fetch origin
git rev-parse origin/codex/studio-reliability-pilot
git merge-base --is-ancestor origin/codex/studio-reliability-pilot HEAD
```

Expected: remote still points to `aae66c21` or an earlier reliability commit and is an ancestor of HEAD. If the remote moved unexpectedly, stop and rebase or resolve before pushing.

- [ ] **Step 2: Push the isolated worktree HEAD by explicit refspec**

Run from the isolated worktree:

```powershell
git push origin HEAD:refs/heads/codex/studio-reliability-pilot
```

Do not push from `C:\Users\laich\.codex\worktrees\gc\smeassistant`. Do not use `--force`.

- [ ] **Step 3: Confirm CI**

Confirm the remote commit matches HEAD and CI passes. If CI fails, fix on the isolated branch, rerun the affected local checks and push again only after approval.

---

### Task 7: Approval-gated protected Preview verification

**Gate:** Confirm the exact protected Preview deployment and scope without inference. Do not merge to `main`, promote to Production or run a model probe.

**Files:**
- No source edits
- Vercel Preview on branch `codex/studio-reliability-pilot`

**Interfaces:**
- Consumes: pushed commit from Task 6 and existing branch-scoped Vercel variables.
- Produces: a READY protected Preview at the exact reliability commit with AI paused.

- [ ] **Step 1: Verify deployment identity**

Record the Vercel deployment ID, commit SHA, branch `codex/studio-reliability-pilot`, `VERCEL_ENV=preview`, READY state and absence of a Production alias.

- [ ] **Step 2: Verify scope controls without printing values**

Confirm the branch-scoped `OPENCODE_API_KEY`, `LLM_BASE_URL=https://opencode.ai/inference/go/v1`, `LLM_MODEL=deepseek-v4.1-flash`, `STUDIO_PREVIEW_AI_BUDGET_ID`, the approved practice workspace allowlist and `AI_DRAFTS_PAUSED=true`. Confirm the dedicated key is still scoped to the service account and branch. Do not run a model-list request or any inference.

- [ ] **Step 3: Verify closed paths**

Confirm no follow-through migration or flag is active and that publishing, mail, scans, billing and scheduled work remain off. Record the private verification reference.

---

### Task 8: Approval-gated paused baseline and handoff

**Gate:** Recording the baseline writes one private system audit event to the Preview database. Require separate explicit approval for that database write.

**Files:**
- Private operations evidence outside Git
- No application source edits

**Interfaces:**
- Consumes: Task 7 serving Preview and `scripts/ops/pilot-ai-baseline.ts`.
- Produces: one baseline tied to the verified existing rehearsal count and evidence digest, with the counter unchanged.

- [ ] **Step 1: Read existing evidence while paused**

Confirm `AI_DRAFTS_PAUSED=true` on the serving Preview. Inspect the existing `studio-preview-ai:<budget-id>` row and existing rehearsal evidence. Record the verified starting count and evidence digest privately. Do not reset or create the row.

- [ ] **Step 2: Record the baseline once**

Run the operator command with the isolated database URL available only in the operator process:

```powershell
$env:AI_DRAFTS_PAUSED = 'true'
pnpm ops:pilot-ai-baseline --budget-id <id> --expected-count <verified-count> --evidence-digest <64-hex> --operator-code <restricted-ref>
```

Expected: `recorded: true`, `startingCount` equals the verified current count and only a redacted digest prefix is printed.

- [ ] **Step 3: Verify no reservation or live state was created**

Confirm the counter is unchanged, no `pilot.ai_reserved`, `pilot.ai_settled` or `pilot.ai_hold` event exists from the baseline step, and AI remains paused. Confirm the legacy UAT quarantine, Eldage draft state and invitation Hold remain unchanged.

- [ ] **Step 4: Prepare the bounded rehearsal handoff**

Record the candidate commit, Preview URL, paused state, baseline result and separate bounded-session approval requirement. Do not send invitations or run inference in this task.

## Plan Self-Review

- **Spec coverage:** Browser harness stabilization covers both local acceptance failures. The accounting-pending UI case covers the approved recovery notice. The clean branch and explicit refspec preserve the reliability-only boundary and existing branch-scoped Preview controls.
- **Step scan:** Each task has a concrete command or observable assertion and one commit or private evidence step. Push, Preview verification and baseline writes are separate gates.
- **Type consistency:** The plan uses existing Playwright helpers and the existing `pnpm ops:pilot-ai-baseline` command. No new runtime interface is required unless a small `warm` helper is added to `AcceptanceEnvironment`.
- **Review Focus:** All five listed risks have an owning task and a command or assertion that verifies it.
- **Proportion:** The plan centers on test-harness changes and operator gates rather than rewriting application code.
