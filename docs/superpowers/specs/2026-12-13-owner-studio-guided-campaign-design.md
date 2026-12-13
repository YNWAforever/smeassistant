# Owner Studio guided campaign design

13 December 2026 · First pilot · Approved for implementation planning only

## What the owner should be able to do

An owner with a confirmed offer starts on Today, creates one Instagram caption or Google Business post, refines it in the conversation, reviews the exact version, and takes the approved text away. On returning, they can say whether they posted it. The pilot asks whether this helps them do useful work a second time.

The owner chose three things during brainstorming.

- Keep Today as the default. Complete one promotion in Studio.
- Put the confirmed offer and editable choices in the chat. Support follow-up instructions in that conversation.
- Use the app for “I posted it”. Record commercial outcomes and repeat use in the existing eight-owner workbook.

The remaining choices below are recommendations for this pilot.

## Approaches considered

| Decision | Benefit | Trade-off |
| --- | --- | --- |
| Guided campaign first · chosen | Tests one useful result using existing offer and version rules | A weekly assistant and broader data connections come later |
| Chat as the new home | Makes the assistant immediately visible | Changes navigation for every owner before we know which task earns repeat use |
| Proactive weekly brief first | Tests recurring value | Adds scheduling, source readiness and consent dependencies |
| Inline brief and chat revisions · chosen | Owners can check all commercial details at once and ask for changes naturally | Needs a link between a conversation and a version |
| One question per turn | Short individual prompts | More turns before seeing a draft and harder to compare facts |
| Existing separate form | Fastest way to reuse the experiment | Interrupts the conversation and moves review to another screen |

An in-app bookings form would create a second place to record results during a small study. Automated attribution depends on verified source mapping. Use the workbook for both cycles.

## Proposed journey

1. Today keeps its priority and offers **Promote an offer** in the existing Ask Kinnso area. Open a fresh, location-scoped Studio brief. A returning owner can resume an existing campaign from its chat. Opening, reloading or selecting a starter never calls a model.
2. Show the offer title, location, price with currency when present, dates, material terms and confirmed brand voice. Changes to commercial facts go through Offers and require a fresh confirmation. Ask only for missing choices. Never assume bookings via WhatsApp or LINE because of the market.
3. The owner picks one channel and edits the goal, audience and booking instruction. Reuse any confirmed voice. If missing, prompt for the required voice before running. Show how usage is counted before **Prepare draft**. Use the existing AI cost and allowance rules.
4. Display an editable draft card in the same thread. **Refine in chat** visibly targets that version. For example, “Make this shorter and warmer” requests a new draft. A normal question still uses ordinary chat. Exiting refinement keeps the draft. Manual edits create a user-authored version. A saved edit is the next refinement’s base.
5. **Review version 2** opens the existing task review in a panel over Studio. On a phone it uses the full viewport. Keep the exact version visible, with the offer and any warnings. Human approval and **Copy** or **Download text** stay separate. Closing restores the chat and focus. The existing task URL remains a fallback.
6. After a successful copy or an initiated download, ask **Did you post this version?** Offer **I posted it**, **Not yet** and **Later**. Show the same question on Today when due. Never infer posting from generation, approval, clipboard use or a download. Label an affirmative answer “Posted · reported by you”. Allow correction through the existing retraction flow.

### Example in the thread

```text
Central · Instagram                       Change channel
Tuesday lunch set · HK$88 · 15 Dec · Dine-in
Goal         Fill the quieter lunch period
Audience     Nearby office teams
Booking      Ask them to book at the counter
                                    [Prepare draft]

You          Make it shorter. Keep the price.
Kinnso       Version 2 · Instagram
             [Edit text]          [Review version 2]
```

This example uses fictional facts. Keep the three interface locales, natural Cantonese in zh-HK, Taiwan wording in zh-TW and market-specific money and dates. Only show the actions that the member may take. Avoid extra descriptions, helper banners and technical identifiers.

## Authority and state

**One scope throughout.** Resolve the current member and authorized saved chat before loading its briefing. Use the conversation’s real location for the header, evidence, offer and review. An inaccessible or archived chat cannot start or change a campaign. Require both a writable conversation and workspace owner or in-scope manager rights. A viewer cannot generate, approve, deliver or report publication. Offer and chat scopes must match, including a workspace-wide offer in an authorized workspace-wide conversation. Give a visible choice to change scope. Never silently convert an all-shop offer into a branch offer.

**Before sending.** Keep unsent text and brief choices in memory by member, workspace, location and conversation or distinct new-draft key. Restore within the current session on task and chat switches. Warn before leaving with unsaved changes if restoration is unavailable. Clear on sign-out or lost access. Do not put customer text in URLs, browser storage, logs or analytics.

**After sending.** Use one explicit campaign command, with a stable request ID for a single user intention. The existing offer promotion logic resolves exactly one action for one channel. The existing task runner creates the draft version on success. Store only a scoped reference on the thread and re-read approved or draft content through current task permissions. Store one-time inputs with the run, separate from reusable shop facts. Reopening a thread must never generate again.

**Revision rules.** Check offer eligibility, revision, scope and base version before the run and again before making a new version current. Preserve earlier versions and authorship. The previous version, confirmed offer and optional one-time wording instruction are the only campaign-specific inputs for revision. Reject changes to confirmed pricing, dates or terms in the brief. Use the existing offer checks for detectable conflicts, display the confirmed terms and require human verification of wording. A stale offer or competing edit requires reload and explicit review. No approval follows an edit to a new version.

**One place to approve.** Use the existing action review controls and server routes, including fresh authorization. Studio and outside agents have no approval ability. Return the already-created version from the task run. Avoid a second version save for that same model output. Count first approved delivery under existing rules and show the returned count. Duplicate requests, reloads and repeated exports must not duplicate work or usage.

**Failure and recovery.** If offers are unavailable or absent, allow fact gathering or opening Offers. With AI paused, keep the brief editable and expose existing Tasks. An interrupted run shows “Check status” before any deliberate retry. Never automatically repeat an unresolved provider operation. A failed clipboard operation leaves posting unknown, displays a recovery option and preserves accurate delivery accounting. A reminder failure never repeats the delivery. Report only the exact approved version that was used.

## Edge cases for the pilot

- **Changing the request.** Keep the offer, scope and channel fixed for a revision. Changing the audience, wording or booking instruction for that same combination creates a new version only on explicit submission. Changing offer, branch or channel starts a separate brief after warning about unsaved edits. If an open action already exists for that offer and channel, offer to resume it. Never overwrite its current version by default. Keep earlier approvals and delivery history attached to their original versions.
- **Delivery accounting.** The existing server receipt and returned usage are authoritative. A successful first export or copy can count even if the browser then closes or clipboard access fails. Distinguish recorded delivery from device success. Repeat with the same operation key for an uncertain result. Do not claim the file reached disk. A failed copy gets recovery guidance, no new pending reminder and no posting assertion.
- **One shared reminder per approved version.** Record pending after a confirmed clipboard write or a download request accepted by the browser. Offer a neutral question inside the campaign and on the next Today visit to eligible owners and in-scope managers. “Later” defers it for 24 hours. “Not yet” dismisses that automatic reminder while keeping the manual reporting option. “I posted it” records that version and removes its reminder. Retracting restores unknown status without automatic nagging. No mail, push notification or new scheduler. Deduplicate across repeat attempts and team members.
- **Repeat use.** A new self-initiated task after the two assigned exercises, within the next agreed business cycle and before a prompt to start new work, qualifies. Exclude the two exercises, retries, edits, re-exports, responses to a posting reminder and facilitator prompts. Record the time and whether any reminder preceded it. Review ambiguous cases conservatively. The facilitator logs one outcome per owner per cycle, including a verified zero or a blank for missing data.

## Release and measurement

Start from the then-current main. The audit matched production to `1eebe242`. The rehearsal commit `9c639de4` and uncommitted local experiment on `455386a6` are sources of tested ideas. Port selected offer, copy and test logic. Preserve newer main fixes to cancellation, collaboration, task runs and offer locking. No wholesale branch merge.

Keep existing Home, Studio and Offers gates. Add a default-off pilot switch with a server-side workspace allowlist for the campaign entry and mutations. Turn the pilot off independently while preserving existing reviews and exports in Tasks. Do not widen the availability of live publishing, scans, outbound messaging or AI access.

Before owner enrolment verify both HK and Taiwan examples in an isolated rehearsal with the actual pilot candidate. Check mobile keyboard and focus, all three locales, viewer and scoped manager roles, expiry, mid-run changes, revoked access, interrupted generation, repeated export and honest self-reporting. Require a bounded model rehearsal separately from fixture tests. Stop on wrong-shop data, invented commercial facts, unapproved public actions or duplicate delivery charges.

Use the local pilot protocol and facilitator workbook in `docs/implementation/owner-platform-v1/` as source material. The workbook `Studio-campaign-pilot.xlsx` also exists at `9c639de4`. Preserve the local additions to `STUDIO-CAMPAIGN-PILOT.md`. The pilot uses four Hong Kong and four Taiwan owners. Counterbalance ordinary Studio and guided tasks. Track time to usable copy, editing, help and corrections. Test a five-minute median as a usability target. Record outcomes only with consent and a source and window. Missing and observed zero differ. Record decisions and whether the second task happened before a reminder.

Use the workbook’s proposed expansion criteria. **Five of eight** use the output, **four of eight** report a result and make a decision and **three of eight** start another task unprompted. Count owners once and keep the denominator at eight. These criteria supersede the earlier audit’s provisional adoption targets. The pilot cannot demonstrate incremental profit.

## Later decisions

Keep KinnsoOS private transfer receipts, AIP analytics reads, MCP client access and the weekly assistant independently releasable. No external connector is required to measure this pilot. Preserve shop, time zone, currency, source, authorization and version identity for those later efforts. No automated sharing, posting, spending, new provider, new market or cross-chat memory in this release.

The builder may choose visual spacing within the Kinnso kit, internal helper names and test fixtures. Use the existing Next.js, TypeScript, Neon and test tooling. Prefer current storage and routes wherever they preserve the stated guarantees.
