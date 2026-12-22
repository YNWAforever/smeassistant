# Owner Studio guided campaign implementation plan

> **Status note (2026-12-22):** the guided-campaign implementation and follow-ups merged to main through PRs #223–#227. The checkboxes below remain the original planning log and are not all updated. Hosted and real-device acceptance remain separate gates.

> **For agentic workers**
>
> Once the owner authorizes implementation, use `superpowers:subagent-driven-development` or `superpowers:executing-plans`. Steps use checkboxes for tracking. This plan authorizes no implementation, deployment, external communication or provider spending.

**Goal**

An owner opens Today, prepares and refines one promotion in Studio, approves the precise version, takes the text away and can tell us whether they used it.

**Architecture**

Studio collects the brief and keeps the conversation in view. The existing offer, action, version and delivery code creates the draft and controls each decision. One new campaign reference connects a turn to a task run, so a reload can recover the result without another generation.

**Tech stack**

Next.js 16 App Router, React, TypeScript, Neon PostgreSQL, Vitest and Playwright. Use Node 24 and Corepack pnpm 9.12.0 from the reviewed baseline.

**Spec**

[Approved pilot design](../specs/2026-12-13-owner-studio-guided-campaign-design.md) · 13 December 2026 · Planning only

**Release decision**

Keep Today. Show one editable brief in the conversation. Approve in a task panel, then ask whether the owner posted it. Keep enquiries, bookings and repeat-use decisions in the facilitator workbook. Expand only when 5 of 8 owners use the output, 4 of 8 report a result and decide what to do next, and 3 of 8 initiate another task unprompted. A safety failure overrides those counts.

**Planning estimate**

With two engineers familiar with this repository and a part-time pilot lead, allow roughly **3–4 weeks to a protected rehearsal**, then two business cycles. Re-estimate after task 4 demonstrates recovery under competing writes. This range assumes the existing isolated fixture stack is usable. Waiting for hosted access or provider approvals is additional.

## Global constraints

- Keep Today and the five owner destinations. A guided promotion produces **one** Instagram caption **or** Google Business post. No automatic posting, ad spend, scans, messaging, external data transfer or persistent preferences.
- Use `en`, `zh-HK` and `zh-TW`. Locale changes wording. Workspace and offer determine currency, timezone, eligibility and price. Preserve Cantonese in Hong Kong and Taiwan-specific phrasing. Use the Kinnso UI kit. Avoid extra labels.
- Require a writable, active conversation and current workspace owner or manager rights at the same scope for campaign changes. Authorize reads separately. Never trust scope, permissions or offer facts from the client.
- Preserve the exact approval, export, rate limit, pause, cost and usage rules. A model run may incur provider cost. An approved version counts against the delivery allowance on its first qualifying delivery. A posting check is a human report.
- Use the campaign brief for this run only. Keep text out of URLs, browser storage, analytics, provider diagnostics and activity records. No schema changes or new packages are planned for the pilot.
- Validate on disposable fixtures first. No production writes or real consumer AI, AIP or KinnsoOS connection is needed for any engineering task.

## Review focus

| Failure to catch | Required behavior | Task |
| --- | --- | --- |
| An old link names branch A and a saved chat in B | Resolve B if still authorized or stop without substituting an unrelated chat | 1 |
| A teammate changes the offer or saves an edit during a paid run | Settle usage, keep the newer work and require fresh review | 4 |
| A response is lost after the server committed | Resume the same request and version without another model call | 4–5 |
| A member loses access while a conversation or review is open | Clear sensitive state and refuse the next read or write | 1, 4, 6 |
| A browser rejects clipboard access after a server receipt | Display the actual count, offer recovery and leave posting unknown | 7 |

---

## Delivery sequence

| Review unit | Owner | Depends on | What can be demonstrated |
| --- | --- | --- | --- |
| 1. Context and draft safety | Studio | Current main | Switch shops and return without losing work |
| 2. Honest starters | Studio | 1 | Select an editable goal once, without sending |
| 3. Inline promotion brief | Studio + merchant | 1–2 | See confirmed details and select one channel behind a pilot switch |
| 4. Versioned campaign runs | Merchant + data | 1 and the brief contract in 3 | Safely create, revise and recover one draft against real fixture SQL |
| 5. Conversation and recovery | Studio | 3–4 | A saved conversation can continue the exact draft |
| 6. Review in Studio | Merchant UI | 4–5 | Human review, approval, copy and download without losing the chat |
| 7. Posting check | Merchant UI + data | 6 | One shared question follows either delivery mode |
| 8. Rehearsal and pilot | QA + pilot lead | 1–7 | Two market journeys, rollback evidence and owner study |

For two engineers, run a Studio track (1–3, 5) and a merchant track (4, 6–7). Work together on 1 and split after the input contract in 3 is agreed. A single engineer can follow the numbered order. Prepare the workbook and fixture matrix early. Merge 1 and 2 independently. Keep the campaign switch off through 7. No connector sits on this release’s critical path.
The riskiest dependency is the gap between a chat turn and a task run. Test it with a lost response and a competing edit before polishing the screen. The first internal demo can stop at task 3. The owner pilot requires all eight tasks.

### How to use the existing work

Use a fresh checkout based on the then-current `origin/main`. At review, GitHub main and Vercel both pointed to `1eebe242`. The active local prelaunch branch started on `455386a6` and already contains unrelated work. Carry only these two planning documents to the implementation checkout. Recheck upstream changes before porting features.

The local `pilot/studio-hosted-rehearsal` commit `9c639de4` contains the offer selectors, 240-character field rules, campaign tests and workbook. Its campaign selector, input loader, browser test and workbook match this workspace. The local form, copy and pilot notes have additional edits. Compare those files separately. Preserve current main’s offer locks, task run deadlines, provider usage, Studio cancellation, sharing, rendering and saved-answer behavior. Do not merge the rehearsal branch wholesale.

### Test and commit convention

The test names and assertions below describe the fixtures to write. Run each task’s focused command after adding the tests, confirm the expected behavior is missing, then run it again after the change and require a pass. A missing dependency or database is an environment problem, not a valid failing test. File paths are relative to the repository root. Extend the existing tests where indicated. New test files live alongside their module or in `test/integration` or `e2e/acceptance`. Quote literal paths with brackets in PowerShell. For each commit stage only that task’s named files, inspect `git diff --cached --check` and `git diff --cached --stat`, then commit the reviewed paths with the suggested subject. Run heavy suites one at a time with `$env:VITEST_MAX_WORKERS='1'`. Use the [development guide](../../DEVELOPMENT.md) for owned PostgreSQL fixtures and browser prerequisites.

## Task 1 · Bind the screen and unsent work to the authorized conversation

**Files**

Modify `app/[locale]/owner/[workspaceSlug]/conversation/page.tsx`, `components/studio/studio-view.tsx`, `components/workspace-shell.tsx` and `lib/repositories/studio.ts`. Add `lib/studio/active-scope.ts` and `components/studio/draft-session.tsx`. Test in the existing conversation `page.test.tsx`, `components/studio/studio-view.test.tsx` and `lib/repositories/studio.test.ts`.

**Contract**

`resolveStudioScope(input: ScopeInput): ActiveScope | null` in `active-scope.ts` takes `ScopeInput` with current membership, permitted locations, requested location slug, optional requested chat ID and its authorized row or null. Define `ScopeInput` and `ActiveScope` in this file using existing membership and conversation types. Return `{ workspaceId, locationId: string | null, locationSlug, conversationId: string | null, writable: boolean }`. A workspace-wide chat is an explicit scope. A null result means unavailable. Distinguish “no chat requested” from “requested chat missing”.

- [ ] Add `opens the saved chat at its actual branch`, `revoked chat has no fallback thread` and `restores only this member’s unsent draft`. Assert header, briefing, evidence, deep links and submit scope all identify B. Switch A → B → A and verify the A text, selected evidence references and new-chat key. A second user sees none.
- [ ] Run `corepack pnpm exec vitest run 'app/[locale]/owner/[workspaceSlug]/conversation/page.test.tsx' components/studio/studio-view.test.tsx lib/repositories/studio.test.ts`. Confirm the mismatched scope and lost draft tests fail first.
- [ ] Resolve membership, then the requested chat, then its permitted scope, list, briefing and starters. Preserve fresh `?new=1` and unambiguous goal links. Prevent unauthorized rows from entering the rail. Align the URL without submitting. Apply the same rule when selecting a chat on the client. An archived chat is read-only.
- [ ] Mount a bounded in-memory draft store above the location-keyed navigation provider, inside the signed-in workspace. Key by actor, workspace, scope and saved chat or stable new-chat slot. Limit the store to 10 entries per signed-in member. Keep the ordinary unsent message separate from the campaign brief and refinement. Revalidate references before restore. If all 10 slots are dirty, prompt to discard a specific slot or cancel. Warn before losing dirty work on reset or departure. Clear on revocation, sign-out or identity change. Ignore late reads from the prior scope.
- [ ] Repeat the focused tests and exercise the ordinary conversation switch, archive and sharing cases. Commit `fix(studio): align chat scope and preserve unsent work`.

## Task 2 · Turn Today starters into editable requests

**Files**

Modify `components/workspace/home/home-view.tsx`, `app/[locale]/owner/[workspaceSlug]/(today)/page.tsx`, the conversation page from 1, `lib/studio/chips.ts`, `lib/studio/copy.ts`, `components/studio/empty-state.tsx` and `components/studio/studio-view.tsx`. Extend `lib/studio/chips.test.ts`, `components/workspace/home/home-view.test.tsx` and the Studio view tests.

**Contract**

`resolveStudioStarters(input: StarterInput): StudioPromptChip[]` in `chips.ts` takes the allowlisted Ask key, optional authorized action chip, briefing chips and localized defaults. Return at most three distinct intentions. Use canonical IDs `starter_ig`, `starter_draft` and a new `starter_week` for `write_ig`, `reply_reviews` and `plan_week` respectively. Keep `starter_priorities` distinct.
For the Instagram case, check the normalized result with a localized briefing and again with the fallback list.

```ts
expect(chips[0].id).toBe("starter_ig")
expect(chips.filter(chip => chip.id === "starter_ig")).toHaveLength(1)
expect(new Set(chips.map(chip => chip.label)).size).toBe(chips.length)
expect(chips.length).toBeLessThanOrEqual(3)
```

- [ ] Reproduce the audit’s 18 cases, three Ask keys × three locales × briefing present or absent. Assert `new Set(ids).size === chips.length`, distinct visible labels, chosen intent first, at most three options and zero message requests until Send. Verify each disabled Home or Studio flag leaves a usable Tasks path.
- [ ] Run `corepack pnpm exec vitest run lib/studio/chips.test.ts components/workspace/home/home-view.test.tsx components/studio/studio-view.test.tsx`. Confirm the duplicates and immediate send fail.
- [ ] Normalize aliases before deduplication. Rank explicit goal, authorized action, Instagram, then context. Use one ranking pass. Weekly planning requests three dated priorities for the next seven days. A Today goal opens the editor with text the owner can change. If a draft exists, preserve it and offer to append the suggestion. A reload never inserts it twice.
- [ ] Repeat the tests. Verify opening and selecting a starter cannot incur provider work. Commit `fix(studio): prepare editable goal starters once`.

## Task 3 · Show a gated, inline brief

**Files**

Adapt `lib/studio/campaign.ts`, `lib/studio/campaign-inputs.ts`, `lib/copy-studio-campaign.ts` and `components/studio/campaign-brief.tsx` from `9c639de4`. Modify `lib/studio/types.ts`, `lib/studio/flag.ts`, the Today and conversation pages and views from 1–2, `components/studio/message-thread.tsx` and `app/styles/screens/studio.css`. Adapt `lib/studio/campaign.test.ts`, `lib/studio/campaign-inputs.test.ts` and `components/studio/campaign-brief.test.tsx`. Extend `lib/studio/flag.test.ts`.

**Contract**

`studioCampaignEnabled(workspaceId: string, env = process.env): boolean` requires `CONVERSATION_HOME_ENABLED`, `CONVERSATION_STUDIO_ENABLED`, `OFFER_PROMOTIONS_ENABLED` and proposed `STUDIO_CAMPAIGN_ENABLED` all exactly `"true"`. Proposed `STUDIO_CAMPAIGN_WORKSPACE_IDS` is a comma-separated allowlist of exact workspace UUIDs. Missing, empty, malformed or wildcard entries fail closed. Keep it server-only.

`loadStudioCampaignInputs(args: LoadStudioCampaignInputsArgs): Promise<StudioCampaignInputs>` receives the resolved scope from 1. Define `CampaignBrief` in `lib/studio/types.ts` with required `goal: string` and optional `audience?: string` and `bookingInstruction?: string`. Trim each field, omit empty optional fields and reject lengths over 240 characters. A choice of `instagram` or `google` is mandatory. Obtain the voice from the confirmed brand or an explicit supported selection.

- [ ] Test `all four switches and the exact tenant must match`, `readable is not necessarily promotable`, `missing voice is requested once`, `no price stays absent` and `opening a brief has no side effects`. Include expired, archived, workspace-wide and out-of-scope offers. Verify that a missing provider preserves the brief. Match 240 and reject 241.
- [ ] Run `corepack pnpm exec vitest run lib/studio/flag.test.ts lib/studio/campaign.test.ts lib/studio/campaign-inputs.test.ts components/studio/campaign-brief.test.tsx`. Confirm the new behavior is absent before implementation.
- [ ] Add a single Today goal `?new=1&ask=promote_offer` with the existing location parameter. Replace the generic Today Instagram suggestion while this goal is available. Keep the total at three visible suggestions and retain the ordinary Instagram starter in Studio. Only eligible editors see it. Render the brief as part of the conversation. Reuse selectors and localized field validation from the rehearsal. Remove the rehearsal’s separate dialog and redirect. Fetch selectors only for an explicit brief or a permitted campaign resume. Ordinary chat loads and disabled workspaces skip the offer query.
- [ ] Require an exact authorized offer scope including null for workspace-wide offers. Show a scope switch for an eligible offer elsewhere without revealing other shops’ details. Use server expiry and the workspace market. Give an empty state with **Open Offers** and **Plan in chat**. Keep the booking instruction optional and channel-independent. Display usage terms, no model call on entry, no invented CTA.
- [ ] Repeat the tests and check phone focus, input method composition and all three locales. Keep the submit control disabled until 5 wires it. Commit `feat(studio): add the pilot brief in the conversation`.

## Task 4 · Extend the existing action run safely

**Files**

Modify `app/api/offers/[offerId]/promotions/route.ts`, `app/api/actions/[actionId]/run/route.ts`, `lib/workspace/runs.ts`, `lib/repositories/artifacts.ts`, `lib/repositories/studio.ts`, `lib/studio/types.ts`, `lib/agents/agents/promotion-copy.ts`, `lib/agents/schema.ts`, `lib/agents/prompt.ts` and `app/api/studio/conversations/[conversationId]/messages/route.ts`. Add `lib/studio/campaign-command.ts` and `lib/repositories/studio-campaign.ts`. Test both changed mutation routes in adjacent `route.test.ts` files, `lib/workspace/runs.test.ts` and new `test/integration/studio-campaign.integration.test.ts`. Check `lib/agents/agents.test.ts` and `lib/agents/offer-checks.test.ts` and review any intentional change to `lib/agents/__snapshots__/agents.test.ts.snap`.

**Contract**

In `campaign-command.ts`, `parseCampaignCommand(raw: unknown): CampaignCommand` accepts only the following fields. Put the wire type in `lib/studio/types.ts`. A fresh submission generates a UUID. A status check or transport retry reuses it.

```ts
type CampaignCommand = {
  requestId: string
  conversationId: string
  offerId: string
  expectedOfferRevision: number
  channel: "instagram" | "google"
  baseVersionId: string | null
  brief: CampaignBrief
  voice?: "warm" | "professional" | "playful" | "direct"
  refinement?: string
}
```

Require UUIDs, positive integer revision, the field limits in 3 and a trimmed refinement of 1–240 characters when present. First run requires a null base and no refinement. A revision names the exact latest saved base and supplies the updated brief or refinement. Never accept client-supplied price, dates, terms, draft history, model or agent choice. Use the persisted task template to select `promotion_copy`.

### 4A · Authorize and link a submission

- [ ] Add `one channel creates one action`, `cannot submit a campaign against another chat’s scope`, `stale offer costs zero preflight calls`, `a competing edit during the model call wins` and `same request returns the committed version`. For simultaneous requests with the same ID assert one run, one provider invocation on a successful first attempt, one thread reference and one version. A reused ID with changed inputs conflicts. Losing write access before completion must not create a usable version.
- [ ] Run `corepack pnpm exec vitest run 'app/api/offers/[offerId]/promotions/route.test.ts' 'app/api/actions/[actionId]/run/route.test.ts' lib/workspace/runs.test.ts lib/agents/agents.test.ts lib/agents/offer-checks.test.ts` and `corepack pnpm exec vitest run --config vitest.integration.config.ts test/integration/studio-campaign.integration.test.ts test/integration/neon-offer-freshness.integration.test.ts`. Confirm failure against the missing campaign path.
- [ ] Keep the existing two calls. First `POST /api/offers/[offerId]/promotions` with exactly one channel, the expected revision and scoped conversation ID for a campaign. Validate the new fields as a pair, gate the pilot and compare the revision under `withLockedOffer`. Retain legacy behavior for ordinary Offers. A reused action with existing work requires an explicit resume choice. Never call this endpoint without the channel list.
- [ ] Then `POST /api/actions/[actionId]/run` with `{ campaign: CampaignCommand }`. The server loads the offer and latest saved base independently. If the key is present reject malformed or mixed legacy inputs. Use the existing 120-second task route, pause, rate limits, provider attempt budget and usage settlement. Keep the 60-second generic Studio stream independent. Validate current membership, writable conversation, authorized action, template, offer, location and offer revision before side effects. Treat the one-time inputs as bounded evidence. Use a fixed task instruction that says what to do with those fields and bump only the promotion prompt version. Do not merge them into `actions.provided_inputs` or the brand profile.
- [ ] In `actionRunRepository.queue`, serialize campaign work under the offer, action and conversation locks in consistent order with existing promotion writes. For new requests, check the latest version even when the expected base is null. Store the normalized command under `action_runs.input.campaign`. Under the action lock look up workspace, action, requesting actor, conversation and request ID before checking for a newer base. Fresh authorization still comes first. Keep `queue` returning a run ID for new work. Use a typed `CampaignReplay` exception with the prior run ID and state caught by the campaign run adapter to return the prior state without calling `start` again. The ordinary queued-run path stays unchanged. Compare against the stored command before reusing it. Preserve the ordinary in-flight and uncertain-usage gates.
- [ ] Persist one localized user request marker in the same short queue transaction via `studioRepository(client, work => work(client)).appendMessage`. Use `{ kind: "campaign", actionId, runId, requestId }` and a neutral caption, without draft text or the brief. Parse the new part in `parseStudioParts`. Exclude fabricated campaign references from imports. Take the transaction-scoped advisory try-lock for the exact `STUDIO_TURN_LOCK_NAMESPACE` and conversation hash used in `lib/studio/turn-session.ts`. Return busy on contention. Check for a live campaign while holding that lock, including after acquiring the existing ordinary turn session. Release the lock after queueing. Return `409 conversation_busy` when another turn owns the conversation. Release any newly acquired session on that path. Use the existing stale-run policy. No database transaction spans provider I/O.

### 4B · Refine and finish without overwriting newer work

- [ ] For refinement, load the base text server-side and give the model only the authorized offer, brand context, selected brief, base and instruction. Retain offer-specific price, missing dates and prohibited-term checks. Treat detected commercial conflicts as blocking for this flow. Ask for an offer change in Offers when needed. Preserve ordinary promotions. A run with `factsNeeded` and no version must show the unresolved inputs in the brief. Test that incomplete facts return a recoverable state and that a request such as “change the price” cannot change the source.
- [ ] In `actionRunRepository.finish`, establish the offer-first lock order before `loadRun` locks the action. Recheck authority, offer revision and expected latest version under lock before creating a campaign version. Bind its actual offer revision and base. A stale or revoked completion must settle the run and usage with a safe reason and create no new version. Handle a competing version conflict without rolling back the usage record. Preserve the last good draft. A successful ordinary task run already returns `versionId` and `versionNo`. Never redeem that output as a second assistant version.
- [ ] Repeat both commands, then run `corepack pnpm exec vitest run lib/studio/turn-session.test.ts lib/studio/turn-cancel.test.ts 'app/api/studio/conversations/[conversationId]/messages/route.test.ts'`. Assert normal task creation, ordinary chat cancellation and existing stale-version protections still pass. Commit `feat(campaign): bind a recoverable promotion run to an authorized conversation`.

## Task 5 · Refine and resume from the conversation

**Files**

Add `app/api/studio/conversations/[conversationId]/campaigns/route.ts` and its adjacent `route.test.ts`, plus `components/studio/campaign-card.tsx` and `components/studio/campaign-card.test.tsx`. Modify `lib/repositories/studio-campaign.ts`, `lib/studio/client.ts`, `lib/workspace/client.ts`, `lib/studio/transcript.ts`, `components/studio/studio-view.tsx`, `components/studio/message-bubble.tsx`, `components/studio/composer.tsx` and the brief from 3. Extend `lib/studio/transcript.test.ts` and `components/studio/studio-view.test.tsx`.

**Contract**

`readCampaignStates(scope: ActiveScope, actorId: string, requestIds: string[]): Promise<CampaignState[]>` in the campaign repository loads the current visible message page in one bounded read. Define `CampaignState` in `lib/studio/types.ts`. A success requires a version ID and a matching action. An invisible or foreign reference returns only an unavailable state. Each result is keyed by request ID with states `pending | needs_input | ready | failed | changed | unavailable`. Only `ready` includes an authorized version, body and warnings. Rehydrate the one-time brief for authorized editors from the linked run, without returning raw run inputs. Return the exact linked version and flag newer work separately. Avoid a full task-detail read for every bubble.

- [ ] Test `one Prepare click calls one selected channel`, `resume never submits`, `a normal question leaves the draft alone`, `refine targets the selected saved edit`, `a lost response recovers without another run` and `transcripts do not expand revoked references`. For a fresh chat assert no persisted conversation until explicit submission.
- [ ] Run `corepack pnpm exec vitest run 'app/api/studio/conversations/[conversationId]/campaigns/route.test.ts' components/studio/campaign-card.test.tsx components/studio/studio-view.test.tsx lib/studio/transcript.test.ts`. Confirm the missing workflow fails.
- [ ] Extend `createPromotions(offerId, [channel], { conversationId, expectedOfferRevision })` to send the new optional pair from 4. Wire conversation creation, promotion resolution and `runAction(actionId, { campaign })` in that order. For an existing draft, refine the linked action directly. Keep a single stable request ID until reconciliation. Disable concurrent Submit. On a reused action show the prior version before proceeding. Keep an explicit **Refine version N** composer mode with Cancel. A changed offer, location or channel starts a separate brief after protecting unsaved work.
- [ ] Implement a read-only GET on the new route with no-store, workspace ID and at most 50 request IDs. Require the stored conversation reference and current access to the underlying task. Derive states from the run and its bound output version. If a response is lost, refresh history first and offer **Check status**. Reconcile by stored request ID even if newer messages have pushed that card off the visible page. Never retry an unresolved model call automatically. A terminal, retryable failure allows one new explicit request. A status check never creates work.
- [ ] Render the card from that read. Reconcile edits through the shared editor in 6. Keep status updates accessible and restore focus on return. Reset local state on scope loss, reject late responses and show a generic unavailable state for old or unauthorized references. The transcript contains only the neutral label. Test an imported transcript containing a forged campaign ID. It must not produce a live card. Preserve the normal message stream and stop control.
- [ ] Repeat the command and existing Studio acceptance cases. Commit `feat(studio): continue a promotion from its saved conversation`.

## Task 6 · Open the existing task review over Studio

**Files**

Modify the conversation page, `components/studio/campaign-card.tsx`, `components/workspace/action-detail-panel.tsx`, `components/workspace/action-detail/types.ts`, `components/workspace/action-detail-view.tsx`, `components/workspace/action-detail/draft-editor-card.tsx`, `components/workspace/action-detail/use-action-editor.ts`, `components/workspace/action-detail/editor-actions.ts`, `components/workspace/action-detail/approval-panel.tsx`, `lib/workspace/action-detail-props.ts`, `lib/workspace/studio-handoff.ts`, `lib/workspace/offer-binding.ts`, `lib/repositories/artifacts.ts` and `app/api/versions/[versionId]/approve/route.ts`. Add `components/studio/campaign-review.tsx`. Extend `lib/workspace/action-detail-props.test.ts`, `lib/workspace/studio-handoff.test.ts`, `components/workspace/action-detail-client.test.tsx` and the campaign integration suite.

**Contract**

`loadCampaignReview(page: OwnerPageContext, ref: CampaignReviewRef): Promise<ActionDetailViewProps | null>` in `action-detail-props.ts` consumes `CampaignReviewRef` with four UUID strings, `{ conversationId, requestId, actionId, versionId }`. Require a real, readable campaign reference and version of that action. Reuse `loadActionDetailProps` and `ActionDetailPanel`. The panel is a presentation of the authorized task. All decisions still go through the existing task and version routes.

- [ ] Test `opens exactly v2 or refuses`, `a dirty edit cannot be approved`, `stale or revoked scope prevents a decision`, `manual v3 is attributed to the member` and `return restores the originating chat`. Assert zero `saveAssistantVersion` calls for a campaign run. Verify that an older approved version is never silently substituted.
- [ ] Run `corepack pnpm exec vitest run lib/workspace/action-detail-props.test.ts lib/workspace/studio-handoff.test.ts components/workspace/action-detail-client.test.tsx 'app/api/versions/[versionId]/versions.test.ts' lib/workspace/offer-binding.test.ts`. Confirm the missing in-chat review case fails.
- [ ] Load the review lazily on `?chat=<id>&location=<slug>&review=<requestId>&version=<versionId>`. Resolve the action from the stored request. Do not accept a second action override. Resolve identity afresh and cross-check chat, scope, action, offer and version before sending props. Never default to latest when a requested version is unavailable. Keep the ordinary action page and `from=studio` return path. For scoped workspace-wide work use the explicit workspace-wide return case. Use the existing overlay behavior in `components/studio/use-studio-overlay.ts` and preserve the normal fallback when the overlay is unavailable. Hide publish controls, profile writes and generic re-generation in this panel. Retain the offer, warnings, text, history, exact approval and delivery controls.
- [ ] Save member text with `saveVersion(actionId, { body, base_version_id })`. Preserve the existing offer binding. Add a server-owned `campaign_run_id` to version metadata for successful campaign outputs and inherit it only on an eligible same-action manual edit. Strip client-supplied markers. Match the marker with its persisted action and source run before displaying it. Keep the original linked version immutable, display newer edits distinctly and explicitly select the saved edit. A new generation supersedes the old draft through the normal version logic.
- [ ] Apply existing price, date and prohibited-term checks to the exact text under review, including manual edits. Add a campaign-only preflight to the approval route that reads the immutable version and current offer after authorization. Preserve atomic database freshness checks. Block detected contradictions. Show terms and the requested corrections, with a link to Offers. Do not claim automated verification of all language. Recheck live scope and offer freshness before approval and first delivery. Respect existing receipts when reconciling a previous operation.
- [ ] Keep **Approve version N**, **Copy** and **Download text** separate. Deliver only the selected approved body. Use the existing idempotency key per version and mode. Trap focus inside the open panel and restore it to the triggering card on close. Prevent loss of dirty edits. On mobile keep the final line and primary control reachable with the keyboard open.
- [ ] Repeat the tests and the integration suite from 4. Verify first copy followed by download and the reverse both give one counted delivery. Commit `feat(studio): review and export the selected promotion version in place`.

## Task 7 · Measure reported use after copy or download

**Files**

Modify `components/workspace/action-detail/editor-actions.ts`, `components/workspace/copy-follow-up-card.tsx`, `components/workspace/home/home-follow-ups.tsx`, `components/studio/campaign-card.tsx`, `lib/workspace/client.ts`, `lib/workspace/copy-follow-up.ts`, `lib/workspace/queries-pages.ts`, `app/api/actions/[actionId]/copy-follow-up/route.ts`, `lib/repositories/copy-follow-up.ts` and `lib/repositories/workspace-read.ts`. Test in the adjacent route tests, `components/workspace/copy-follow-up-card.test.tsx`, `components/workspace/action-detail-client.test.tsx`, `lib/repositories/copy-follow-up.test.ts` and `test/integration/studio-campaign.integration.test.ts`.

**Contract**

Extend `recordCopyFollowUp` with `mode?: "copy" | "export"` for the pending decision. Legacy entries default to copy. Preserve the stored mode for answers. Keep `markApplied(actionId, { output_version_id: versionId })` for **I posted it**. The existing applied route enforces approved version ownership. Do not send a versionless assertion from this workflow.

- [ ] Test `copy succeeds then download reuses the reminder`, `download works without a clipboard row`, `clipboard denial never creates pending`, `one teammate answers and the other sees the updated status` and `later is due at 24 hours`. Assert a non-campaign download cannot enroll, the exact approved version is reported and a repeated answer makes no duplicate assertion. On retraction, report unknown for every affected version and keep the old reminder dismissed.
- [ ] Run `corepack pnpm exec vitest run 'app/api/actions/[actionId]/copy-follow-up/route.test.ts' 'app/api/actions/[actionId]/applied/route.test.ts' components/workspace/copy-follow-up-card.test.tsx components/workspace/action-detail-client.test.tsx lib/repositories/copy-follow-up.test.ts`. Confirm download-only eligibility fails first.
- [ ] Record pending after actual clipboard success or after the browser download helper initiates the file. Verify the version, eligible campaign origin and matching exported delivery on the server. Extend both the follow-up write and Today read predicates, which currently hard-code copy. Use the server-owned campaign marker from 6 and a matching delivery for download-only eligibility. Persist the mode on each decision, including “Later”. Skip new pilot download reminders when the switch is off. Keep legacy copy prompts unchanged. New campaign prompts must identify the channel, shop and version, with neutral wording for downloads.
- [ ] Use the same reminder state in Studio and Today. A pending entry is immediately eligible. **Later** is eligible again after 24 hours. **Not yet** suppresses automatic prompts. Both send the expected record ID. A conflicting newer response refreshes state. An existing assertion takes precedence. Show **Posted · reported by you** after a successful assertion. Reuse the existing task-wide retraction with an explicit warning that it withdraws all live owner reports on that task. A correction leaves use unknown. Keep a deliberate manual reporting path.
- [ ] If the server counted usage but the clipboard failed, show that distinction and offer retry. On reminder failure link to the task without repeating the export. No scheduler or message is needed. Repeat the tests plus the SQL suite from 4 and `corepack pnpm exec vitest run --config vitest.integration.config.ts test/integration/neon-action-applications.integration.test.ts` and verify time boundaries at 23h59m and 24h. Commit `feat(campaign): ask about actual use after copy or download`.

## Task 8 · Rehearse, then decide whether to expand

**Files**

Port `e2e/acceptance/studio-campaign.spec.ts` from `9c639de4`. Extend `e2e/acceptance/conversation-studio.spec.ts`, `e2e/acceptance/offer-promotion.spec.ts` and `e2e/acceptance/content-approval-journey.spec.ts`. Carry forward `docs/implementation/owner-platform-v1/STUDIO-CAMPAIGN-PILOT.md` and the blank `Studio-campaign-pilot.xlsx` from the same directory. Include the switches, failure recovery and rollback in `docs/integration/DEPLOY.md`. Preserve existing local rehearsal notes. Never commit merchant observations.

- [ ] Write `campaign can be revised, reviewed, delivered and reported without leaving Studio`. Start at Today. Resume after a refresh. Check the approved body against clipboard text and the post body in the downloaded file. Treat any channel-specific export formatting separately. Test a reminder and a correction. Record the ordinary Studio baseline before changing any expectations. Replace separate-dialog assumptions from the old rehearsal.
- [ ] Run `corepack pnpm exec playwright test --config playwright.acceptance.config.ts --retries=0 studio-campaign.spec.ts conversation-studio.spec.ts offer-promotion.spec.ts content-approval-journey.spec.ts`. Confirm the old flow cannot satisfy the new inline journey. Use the owned test harness with fixture providers, never a production origin.
- [ ] Complete this matrix and rerun the browser command with retries disabled. Keep each role and location visible in the test name.

| Scenario | Pass condition |
| --- | --- |
| HK · Google Business · HK$88 | Correct terms, selected version and booking instruction. Copy twice, then download. One count. No live post. |
| Taiwan · Instagram · NT$180 | Same checks in reverse delivery order. No price or locale drift. |
| en, zh-HK, zh-TW · 390 and 1440 px | Editable starter and single clear next action. No clipped content or keyboard trap. Verify physical phone keyboard separately. |
| Owner, scoped manager, workspace viewer, chat viewer, revoked member | Every read and change respects both permissions. No unrelated chat fallback. |
| Offer updated before submit and during generation, two tabs, interrupted network | Stale work cannot replace a current version. Recover a committed result exactly once. |
| AI paused, clipboard blocked, pilot disabled mid-flow | Preserve edits where permitted. Show accurate status. The normal task review and earlier exports remain accessible. |

- [ ] From a clean checkout use `corepack pnpm install --frozen-lockfile`, then `corepack pnpm typecheck`, `corepack pnpm lint`, `corepack pnpm test`, `corepack pnpm test:integration`, the acceptance command above, `corepack pnpm build` and `corepack pnpm test:js-budget` sequentially. Require successful exits and no unexpected skips. Investigate failures individually and repeat the affected full suite. Commit `test(studio): rehearse the guided campaign and document pilot controls`.
- [ ] On a separately authorized, protected rehearsal, use the exact candidate with isolated Auth, database and two synthetic shops. Reconfirm workspace IDs, current offers, tests for manager and viewer and server switches. Keep external posting, mail, scans and billing off. Rehearse paused generation first. Only with a bounded provider allowance test one real generation and revision per market. Capture version IDs, counts and redacted timings. Do not reuse assumptions about the November preview.
- [ ] Prove rollback by disabling `STUDIO_CAMPAIGN_ENABLED`. New campaign starts, campaign commands and new pilot download prompts disappear. Existing Tasks remain reviewable under their normal permissions. Retain approved versions, audit and delivery records. Stop immediately on wrong-shop content, invented commercial facts, a duplicate charge, unauthorized activity or an unresolved usage discrepancy.

### Study protocol and decision

The pilot lead uses an access-restricted copy of the existing blank workbook, after consent. Enroll four verified owner-operators in each market with a genuine offer due within two weeks. Use the owner’s real contact channel and currency.

1. **First session.** Use the workbook’s counterbalanced order for two comparable tasks, ordinary Studio and guided. Time from starting each task to usable copy. Record active editing time, coaching, corrections, approval and first export separately. Keep the ordinary comparison on the same main and test with comparable offers, avoiding reusing a draft across study conditions. A five-minute median for guided tasks is a usability target. Report failures alongside timings.
2. **First business cycle.** Record actual use and its source. Ask for the period, observed enquiries, bookings or redemptions and the decision to repeat, change or stop. Capture costs only if volunteered and within consent. Blank means unknown. An observed zero stays zero. Do not claim incremental profit.
3. **Second cycle.** Check whether the owner independently started a different task after both exercises and before prompting. Timestamp it. Exclude facilitator assignments, replies to the posting check, retries, edits and exports. Capture the second result and any changes in price, staffing or availability.

| Expansion criterion | Count each owner once across both cycles |
| --- | --- |
| Actually used the output | At least 5 of 8 |
| Reported a result and made a business decision | At least 4 of 8 |
| Initiated another task without prompting | At least 3 of 8 |

Keep all eight in the denominator and show HK and Taiwan alongside the combined count. Expand only if all three thresholds and the safety checks pass. Low use calls for reviewing draft quality and delivery friction. Low follow-up calls for checking timing and wording. Low repeat use calls for interviews on the next owner job. An eight-owner trial is directional evidence.

## After the pilot

| Evidence from owners | Independent next experiment | Condition before wider access |
| --- | --- | --- |
| They repeatedly ask about availability or price | Draft an enquiry response from the same confirmed offer | Human review and owner-controlled sending |
| They want to know whether to run the offer again | Compare two complete periods using manual totals, then one read-only Fimmick AIP analytics source | Verify sandbox, branch mapping, retention, cost, missing data and revocation. Do not infer bookings from page views. |
| They want distribution through KinnsoOS | Save the existing private transfer receipt and show unknown vs delivered | Rehearse a lost response, an identical retry and a discarded receipt. Keep transfer consent separate. |
| They want their own AI app to help | Evaluate [read-only MCP PR #222](https://github.com/YNWAforever/smeassistant/pull/222) independently. Start with an owner-authorized brief | Recheck merge status, consent, scoped reads and disconnect with each actual client. Grok Bot and Meta Muse compatibility remain unverified. |
| They ask for recurring help | Preview a weekly brief with explicit opt-in, approved preferences, pause and cost limits | Use the branch’s local time. No outbound work by default. |
| Demand appears outside HK and Taiwan | Pilot one additional market and one channel | Verify currency precision, IANA time zone, locale, source rights, retention, channel eligibility, tenant budgets, load and rollback. |

The proposed commercial pilot has no dependency on these later experiments. Each one needs a separate release decision.
