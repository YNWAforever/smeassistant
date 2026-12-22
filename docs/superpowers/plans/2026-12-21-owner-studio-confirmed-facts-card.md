# Owner Studio Confirmed Facts Card Implementation Plan

> **Status note (2026-12-22):** implemented on draft PR #228 and reconciled into the local prelaunch-main-repair candidate. The checkboxes below remain the original planning log. Hosted acceptance remains a separate gate.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show each confirmed offer in Owner Studio as a labeled Confirmed Facts Card, and let a person who can manage that offer open the existing Offers form and return to Studio.

**Architecture:** The server adds a `canEdit` flag to each Studio offer using the existing `canManageOffer` rule. The brief renders the same offer fields as a labeled list and, only when `canEdit` is true, links to the existing Offers page with a validated `editOffer` intent and a reconstructed Studio return path. Saving, confirming, and stale-offer filtering stay on the current Offers and Studio rules.

**Tech Stack:** Next.js App Router, React client components, Vitest, Testing Library, existing offer and Studio copy.

**Spec:** `docs/superpowers/specs/2026-12-21-owner-studio-confirmed-facts-card-design.md`

## Global Constraints

- Work only in `C:\Users\laich\.codex\worktrees\gc\smeassistant` on `codex/studio-reliability-pilot`.
- Quiet window stays in force through 23 December 2026 18:00 HKT/SGT. Do not send mail, read Gmail, or contact anyone.
- `AI_DRAFTS_PAUSED`, `MAIL_PAUSED`, and `SCANS_PAUSED` stay true. Do not change Vercel settings, deploy, or call a model.
- Do not add tables, columns, migrations, or new offer fields. Do not change offer create, update, confirm, or archive APIs or SQL.
- Do not change `renderConfirmedOffer`, model prompts, approval, versions, copy, download, publishing, usage, ledger, budget, or pause controls.
- Do not infer drinks, dishes, service hours, or any fact that is not already stored on the offer.
- Missing price uses the existing Offers `meta.noPrice` text. Missing details or terms show `Not recorded` / `未記錄` / `未記錄`. That text is neutral, not an error or warning.
- Field labels reuse existing Offers copy: Price / 價錢 / 價格, Valid / 有效期 / 有效期間, What the offer includes / 優惠內容 / 優惠內容, Terms / 條款 / 條款.
- New copy keys are exactly `factsNotRecorded`, `editOffer`, and `backToStudio`, with the English, zh-HK, and zh-TW strings in the spec.
- Implementation starts only after the plan is reviewed. This plan does not authorize a Preview deploy.

## Review Focus

- An `editOffer` value that is missing, malformed, outside the visible list, or not manageable must leave the Offers list closed and must not reveal another scope's offer. Task 3 tests this.
- A manager who can use a workspace-wide offer but cannot manage it must see the facts and must not see Edit this offer. Task 1 and Task 2 test this.
- After a real edit, the offer returns to draft and loses confirmation, and Studio must not keep showing it as confirmed facts. Task 4 checks the existing save rule and the Studio stale state.
- A save that changes nothing must keep the revision and the confirmation. Task 4 reuses the existing Offers API test.
- Returning to Studio after an edit must reload the latest campaign inputs, so the previous revision is not shown as current confirmed facts. Task 4 tests this.

## File Structure

- Modify `lib/studio/campaign.ts` to add `canEdit` on `StudioCampaignOffer`.
- Modify `lib/studio/client.ts` so campaign inputs require a boolean `canEdit`.
- Modify `components/studio/campaign-brief.tsx` to render the labeled facts card and the edit link.
- Modify `lib/copy-studio-campaign.ts` and `app/styles/screens/studio.css` for the three locales and the card layout.
- Modify `components/workspace/new/offers-mode.tsx` to accept and validate `editOffer`, `fromStudio`, and `chat`.
- Modify `components/workspace/offers-view.tsx` to open the existing form and clear the edit intent.
- Modify the matching tests listed in each task.

---

### Task 1: Server `canEdit` on Studio offers

**Files:**
- Modify: `lib/studio/campaign.ts`
- Modify: `lib/studio/client.ts`
- Test: `lib/studio/campaign.test.ts`
- Test: `lib/studio/client.test.ts`

**Interfaces:**
- Consumes: `canManageOffer(membership, locationId)` from `lib/workspace/offers.ts`.
- Produces: `StudioCampaignOffer` gains `canEdit: boolean`. `selectCampaignOffers` sets it with `canManageOffer(membership, row.locationId)`. `readStudioCampaignInputs` accepts an offer only when `typeof offer.canEdit === "boolean"`.

- [ ] **Step 1: Write the failing tests**

In `lib/studio/campaign.test.ts`, extend the existing owner case so the selected offer also matches `canEdit: true`. Add this case:

```ts
it("lets a manager use a workspace-wide offer without marking it editable", () => {
  const manager = { ...membership, role: "manager" as const, locationScope: ["shop"] }
  const rows = [{ ...offer, locationId: null }]
  const result = selectCampaignOffers({ ...args, membership: manager, scope: { ...scope, locationId: null, locationSlug: "all" } }, rows)
  expect(result.offers).toEqual([expect.objectContaining({ id: "a", canEdit: false })])
})
```

In `lib/studio/client.test.ts`, add a campaign-inputs response whose offer omits `canEdit`, and expect `{ ok: false, code: "unavailable", error: "invalid_response" }`.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `pnpm exec vitest run lib/studio/campaign.test.ts lib/studio/client.test.ts`

Expected: FAIL because `canEdit` is absent.

- [ ] **Step 3: Add the flag and the client check**

Import `canManageOffer` in `lib/studio/campaign.ts`. Add `canEdit: boolean` to `StudioCampaignOffer` and set it in the existing map. In `readStudioCampaignInputs`, reject the payload when any offer lacks a boolean `canEdit`. Update existing offer fixtures in these two test files so they include `canEdit`.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `pnpm exec vitest run lib/studio/campaign.test.ts lib/studio/client.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/studio/campaign.ts lib/studio/client.ts lib/studio/campaign.test.ts lib/studio/client.test.ts
git commit -m "add canEdit to studio campaign offers"
```

### Task 2: Labeled facts card and edit link

**Files:**
- Modify: `components/studio/campaign-brief.tsx`
- Modify: `lib/copy-studio-campaign.ts`
- Modify: `app/styles/screens/studio.css`
- Modify: `components/studio/campaign-brief.test.tsx`
- Modify: `components/studio/studio-view.test.tsx`

**Interfaces:**
- Consumes: `StudioCampaignOffer.canEdit` from Task 1, `slot.conversationId`, `campaign.locationSlug`, and existing Offers labels from `copy[locale].workspace.offers`.
- Produces: a definition list with labels Price, Valid, What the offer includes, and Terms. When `offer.canEdit` is true, a link named Edit this offer whose href is `/owner/{workspaceSlug}/actions/new?mode=offer&location={locationSlug}&editOffer={offer.id}&fromStudio=1`, plus `&chat={conversationId}` only when `slot.conversationId` matches the existing campaign UUID pattern.

- [ ] **Step 1: Write the failing tests**

Update the fixture offer in `campaign-brief.test.tsx` to include `canEdit: true`. Replace the current "no price stays absent" expectation with a test that the card shows `Price`, `No fixed price`, `Valid`, `What the offer includes`, `Terms`, and the stored details and terms. Add:

```tsx
it("shows Not recorded for empty details and terms, and hides edit when the offer is not editable", () => {
  render(brief({ campaign: { ...campaign, offers: [{ ...offer, details: "", terms: "", canEdit: false }] } }))
  expect(screen.getAllByText("Not recorded")).toHaveLength(2)
  expect(screen.queryByRole("link", { name: "Edit this offer" })).toBeNull()
})

it("links an editable offer to the existing Offers form and keeps the Studio return", () => {
  render(brief())
  expect(screen.getByRole("link", { name: "Edit this offer" })).toHaveAttribute(
    "href",
    "/en/owner/cafe/actions/new?mode=offer&location=central&editOffer=set&fromStudio=1",
  )
})
```

Add one zh-HK render that expects `未記錄` and `修改此優惠`, and one zh-TW render that expects `未記錄` and `編輯這項優惠`. Update `studio-view.test.tsx` campaign offer fixtures to include `canEdit: true` so the brief still renders.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `pnpm exec vitest run components/studio/campaign-brief.test.tsx components/studio/studio-view.test.tsx`

Expected: FAIL because the labels, Not recorded text, and edit link are absent.

- [ ] **Step 3: Render the card**

Add the three new copy keys to all three locales in `lib/copy-studio-campaign.ts`. In `StudioCampaignBrief`, replace the unlabeled paragraphs with a `dl`. Keep the existing offer selector, capped notice, stale alert, and Open Offers link. Show the edit link only for the selected offer when `offer.canEdit` is true. Build the href with `withLocation` and do not accept a caller-supplied return URL. Add card styles under `.studio-campaign-facts` so labels and values wrap on a narrow screen and status is not conveyed by color alone.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `pnpm exec vitest run components/studio/campaign-brief.test.tsx components/studio/studio-view.test.tsx`

Expected: PASS. The existing stale-revision test still hides the previous facts. The card styles must let labels and values wrap. A phone-width visual check waits for a later approved preview, because this plan does not deploy.

- [ ] **Step 5: Commit**

```bash
git add components/studio/campaign-brief.tsx components/studio/campaign-brief.test.tsx components/studio/studio-view.test.tsx lib/copy-studio-campaign.ts app/styles/screens/studio.css
git commit -m "show confirmed offer facts as a labeled card"
```

### Task 3: Open the existing Offers form from Studio

**Files:**
- Modify: `components/workspace/new/offers-mode.tsx`
- Modify: `components/workspace/offers-view.tsx`
- Test: `components/workspace/new/offers-mode.test.tsx`
- Test: `components/workspace/offers-view.test.tsx`

**Interfaces:**
- Consumes: `page.query.editOffer`, `page.query.fromStudio`, `page.query.chat`, the already filtered `offers`, and `canManageOffer`.
- Produces: `OffersView` props `initialEditOfferId: string | null` and `studioReturnHref: string | null`. `initialEditOfferId` is the offer id only when it is a UUID, present in the filtered list, and manageable. `studioReturnHref` is set only when `fromStudio` is exactly `1`. The href is `/{locale}/owner/{workspaceSlug}/conversation?location={locationSlug}&chat={chat}` when `chat` is a UUID, otherwise `/{locale}/owner/{workspaceSlug}/conversation?location={locationSlug}&new=1&ask=promote_offer`. `locationSlug` is the current location query when it is a known location or `all`, otherwise `all`.

- [ ] **Step 1: Write the failing tests**

In `offers-mode.test.tsx`, add cases that pass `editOffer` for a visible manageable offer and expect `initialEditOfferId` to equal that id. Add cases for a malformed id, an id absent from the filtered list, and a manager viewing a workspace-wide offer, each expecting `initialEditOfferId: null`. Add a `fromStudio=1` case with a valid `chat` UUID and expect the reconstructed conversation href. Add a case with `fromStudio=1` and a malformed `chat`, and expect the href to omit `chat` and include `new=1&ask=promote_offer`. Add a case with a `returnTo=https://example.test` query and expect that value not to appear in `studioReturnHref`.

In `offers-view.test.tsx`, render with `initialEditOfferId: "offer-1"` and a manageable offer, and expect the existing edit form to be open. Render with `studioReturnHref` and expect a link named Back to Studio. Close the form and expect `router.replace` to be called with a URL that no longer contains `editOffer`.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `pnpm exec vitest run components/workspace/new/offers-mode.test.tsx components/workspace/offers-view.test.tsx`

Expected: FAIL because the new props and return link do not exist.

- [ ] **Step 3: Validate the intent and open the existing form**

In `offers-mode.tsx`, compute the two props from the filtered offers and the current membership. Do not read any return URL query. In `OffersView`, initialize the editor from `initialEditOfferId` only when that offer is manageable. On close or successful save, clear the editor and replace the current URL without `editOffer`, keeping `mode`, `location`, `fromStudio`, and `chat`. Show Back to Studio only when `studioReturnHref` is present. Use the existing `OfferForm`. Do not add a new save path.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `pnpm exec vitest run components/workspace/new/offers-mode.test.tsx components/workspace/offers-view.test.tsx`

Expected: PASS. Existing viewer and location-scope tests still pass.

- [ ] **Step 5: Commit**

```bash
git add components/workspace/new/offers-mode.tsx components/workspace/offers-view.tsx components/workspace/new/offers-mode.test.tsx components/workspace/offers-view.test.tsx
git commit -m "open a studio offer in the existing offers form"
```

### Task 4: Return refresh and unchanged save rules

**Files:**
- Modify: `components/studio/studio-view.test.tsx`
- Test: `app/api/offers/offers.test.ts`
- Test: `components/studio/campaign-brief.test.tsx`

**Interfaces:**
- Consumes: the edit link from Task 2 and the return href from Task 3.
- Produces: evidence that a later campaign-inputs read replaces the previous offer, that a changed revision is treated as stale, and that an unchanged save keeps confirmation.

- [ ] **Step 1: Write or identify the failing checks**

In `studio-view.test.tsx`, add a case that first renders the confirmed Lunch offer, then returns a campaign-inputs payload with the same offer id, a higher revision, and details `Refreshed details`. Expect the brief to show the changed notice or the refreshed details, and not to keep presenting the earlier revision as current confirmed facts. The existing refresh test around the `Refreshed details` payload is the starting point. Extend it so the card labels remain visible after the refresh.

Keep the existing `campaign-brief.test.tsx` stale-revision test. Keep the existing `offers.test.ts` case `answers 200 with the unchanged offer and records no audit row when nothing changed (F5)`. The existing integration case `update bumps revision, resets to draft, clears confirmation, and reports changed fields` in `test/integration/neon-offers.integration.test.ts` remains the proof that a real edit clears confirmation. Run it only if the project's integration database is already configured. Do not create credentials or change the SQL.

- [ ] **Step 2: Run the checks**

Run: `pnpm exec vitest run components/studio/studio-view.test.tsx components/studio/campaign-brief.test.tsx app/api/offers/offers.test.ts`

Expected: the new refresh assertion fails until the brief renders the refreshed payload. The unchanged-save API test already passes and must stay passing.

- [ ] **Step 3: Make the return path reload**

The Back to Studio link is a normal navigation to the reconstructed conversation URL. The conversation page already calls `loadStudioCampaignInputs` when the brief is open. Do not add polling. If a return navigation can reuse the previous `campaignInputs` prop without a new read, set `export const dynamic = "force-dynamic"` on `app/[locale]/owner/[workspaceSlug]/conversation/page.tsx` and add no other page change.

- [ ] **Step 4: Run the focused suite**

Run: `pnpm exec vitest run lib/studio/campaign.test.ts lib/studio/client.test.ts components/studio/campaign-brief.test.tsx components/studio/studio-view.test.tsx components/workspace/new/offers-mode.test.tsx components/workspace/offers-view.test.tsx app/api/offers/offers.test.ts`

Expected: PASS. Then run `pnpm exec tsc --noEmit` and expect no errors. Do not run a deploy, a model call, or any mail or scan command.

- [ ] **Step 5: Commit**

```bash
git add components/studio/studio-view.test.tsx app/[locale]/owner/[workspaceSlug]/conversation/page.tsx
git commit -m "reload studio facts after returning from offers"
```

If the conversation page did not need the dynamic export, commit only the test file.
