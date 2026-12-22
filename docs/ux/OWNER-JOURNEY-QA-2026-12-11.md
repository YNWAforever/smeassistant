# Owner journey QA — 2026-12-11

Production (`smeassistant.vercel.app`, `main` at `ef6fa22d`), UAT workspace `smeassistant-uat-sme-uat-20261016-cb1419df`, signed in as its owner. Phone width (391 px) first, then a 1440 px desktop, in English and zh-HK. Test data was typed into the UAT workspace only; nothing was confirmed, copied or exported, so no allowance was used.

## Status

All sixteen findings have fixes in `main`:

- **F-01, F-02:** #208.
- **F-03 to F-10:** #209.
- **F-11 to F-16:** #210.
- **Task template wording (zh-HK):** #211, the rest of practical fix 8. Open tasks pick up the new wording on their next scan; new tasks get it at once.

F-01 was re-tested on production after #208. The other fixes were re-tested locally on 2026-12-12, below.

## Re-test, 2026-12-12 (local)

`main` at `a9616be0`, run on the isolated stack the acceptance tests use: a throwaway Docker PostgreSQL, fixture sign-in and mail, and a fixture AI. The workspace was seeded with five tasks (four from the real templates) and no scan. Phone width (375 × 812) where it matters, English, and zh-HK for the wording.

| Finding | Result | What was seen |
|---|---|---|
| F-03 Kinnso markdown | **Not re-tested** | Kinnso chat needs `CONVERSATION_STUDIO_ENABLED`; the restarted stack with it on did not come up. The CI "Kinnso enabled acceptance" check passed on #209 to #211. |
| F-04 Facts travel | **Not reachable here** · fixed in #212 | "Also save to shop profile" needed scan-derived questions; the seed has no scan. See the gap below. |
| F-05 Task card state | Pass | "Draft ready · Check the draft" after a draft; "Draft didn't finish · try again" with **Try again** after a failed one. |
| F-06, F-07 Results next step | Not re-tested | Needs a scan; the seed has none. |
| F-08 Done view | Pass | Tasks has **Completed · 2** with date and **View task**. Cards say "Applied (reported)" where Today says "Posted (you told us)", and don't show what was copied. |
| F-09 Saved answers | **Partial** · fixed in #212 | See the gap below. |
| F-10 New task on a phone | Pass | No "Your idea"; neutral example; inputs as neutral chips; picking a card scrolls to **Start writing** mid-screen. |
| F-11 Follow-up card | Pass | "Check your posted reply · Next: find the review on Google and see the reply is there." |
| F-12 Loading feedback | Pass | The tapped button shows "Loading…" within 120 ms. |
| F-13 Plurals, tab titles | Pass | "1 task on this page"; tabs "Task" and "New task". |
| F-14 Notifications | Pass | In-app list first, email folded. "Version 1 confirmed", "Confirmed text copied · Used this month: 1 of 3", "A draft didn't finish · Nothing was used up." |
| F-15 Cantonese tasks | Pass | zh-HK Tasks: 請最近嘅客人喺 Google 留評論, 改好 Instagram 簡介, 頭兩行講清楚你做咩、喺邊、點樣預約. |
| F-16 One button, profile Save | Pass | One draft button, no "agent". Profile **Save** is off until a change and off again when it's undone; one date style. |

### Gap found: answers still vanish outside scan questions (F-09, F-04) · fixed in #212

"Your answers" and "Also save to shop profile" are built only from the FAQ questions a scan supplies. Two cases still lose what the owner typed after saving:

- **Inputs that aren't FAQ questions.** On "Sharpen the Instagram bio", **Approved claim** and **CTA link** were saved and used for the draft, then shown nowhere.
- **FAQ tasks without scan questions.** The three fields fall back to "Owner fact 1–3", and the answers disappear the same way.

**Fixed in #212 (318432ab):** "Your answers" now lists every answer the owner typed on the task under its field name, and **Edit answers** reopens the form with them. Values copied from the brand profile are left out. **Also save to shop profile** is offered where a profile field fits (opening hours, booking link). Covered by unit and page tests; see the production re-check below.

### Smaller notes · all fixed in #213

- After a failed draft the task page shows two buttons, **Reload draft and run status** and **Write a draft**, and says "Last generation failed". F-16 asked for one button and plain words.
- The task page's posted mark says "not independently verified" and "Withdrawing takes back the claim", the tone F-11 removed from Today.
- When a draft was refused (409, the AI budget still holding an earlier failed run), the task page showed no message: the click seemed to do nothing. The local stack caused this refusal, but any 409 there would look the same to an owner.
- A confirmed task offers **Export again (not counted twice)** next to **Download text file**: two names for one action.

**Fixed in #213 (90d97ed3):** an unconfirmed draft offers only **Check for a saved draft**, and a failed one says "The last draft didn't finish."; a refused draft keeps its reason on the page; the posted mark says "the next scan checks it" and **Undo this mark**; the repeat download reads **Download again (already counted)**. The updated acceptance tests passed in CI; see the production re-check below.

## Production re-check, 2026-12-12

On production (deploy e7bafb5a, which includes #212 and #213), in the English UAT test workspace. Pages were only opened and read: nothing was saved, confirmed, copied or posted.

| Check | Task | Result |
|---|---|---|
| Done mark wording (#213) | "Reply to unanswered Google reviews", "Local search brief" | Pass. "You marked this done on … · the next scan checks it", **Undo this mark**, and the hint "If you haven't done it yet, undo the mark. Activity keeps a note that it was undone." None of the old wording remains. |
| Repeat download label (#213) | "Local search brief" (confirmed, downloaded) | Pass. **Download again (already counted)**. |
| Saved answers (F-09, F-04) | "Add clear FAQ answers for search and AI" | Pass. "Your answers" lists the three saved answers with **Edit answers** and **Also save to shop profile**. |

Not checked on production:

- **#212's new case**, answers outside the FAQ questions (for example the Instagram bio's approved claim and link). The workspace has no open task with those fields; page tests cover it.
- **#213's failed and refused draft states.** Showing them would mean making a real draft fail on production; unit and acceptance tests cover them.

## Production re-check of the open items, 2026-12-12

On production (deploy 3a24d6b2, which includes #212 to #217), in the English UAT test workspace. One test task was created and answered ("Fix the website basics", approved claim "UAT test shop, open since 2020"); nothing was confirmed, copied or exported.

| Check | Result | What was seen |
|---|---|---|
| F-03 Kinnso markdown | Pass | A Kinnso answer shows as a real list (four items) with seven bold phrases. No raw `**`, `#` or backticks. |
| F-06 Results next step | **Partial** · fixed on `fix/results-google-connected` | The card shows the scan date and age, **See the Growth plan** (lite tier), what couldn't be checked and **Open connections**. But it said "Connect Google so the next scan can read your profile" while Google shows **Connected**: the scan (16 Oct) ran before Google was connected (20 Oct). |
| F-07 Old evidence flagged | Pass | Results: "This scan may be out of date · Last scan: 16 Oct 2026 (8 weeks ago)". Today: "Based on the scan from 16 Oct 2026 (8 weeks ago). Check Results". |
| Typed answer status (#212, #216, #217) | **Not reachable** | The draft run came back asking for more facts, so the task card correctly says **Needs details**. "Answers saved" only shows when answers are saved and no draft has started or finished, which this flow doesn't produce. Unit and page tests cover it. |
| Failed or refused draft (#213) | **Not checked** | It would mean making a real draft fail on production. Unit and acceptance tests cover it. |

**F-06 fix:** when Google is connected now, the gap reads "Google is connected now, so the next scan can read your profile." (en, zh-HK, zh-TW) and no longer asks the owner to connect it.

### New findings from the website-basics run

- **Kinnso asks to confirm a claim the owner just typed.** After the owner answers **Approved claim**, the follow-up questions include "Confirmation of whether 'UAT test shop, open since 2020' is an approved claim". The prompt lists the shop profile's approved claims (none here) apart from the typed one, so the model treats the typed claim as unconfirmed. Counting the typed claim as approved for that run would remove the question.
- **Kinnso asks for the business name.** Non-review drafts are given the location's name, not the business name. In this workspace the location is called "UAT primary cb1419df", so the model asked. Real shops usually name the location after the business, so this may only show on test data.
- **Typed answers are hidden while follow-up questions are open.** "Your answers" shows only when no question form is open, so the typed claim appears only inside the follow-up question's wording.

**Fixed in #219 (c663118c):** a claim typed into **Approved claim** counts as approved for that task's drafts (except review replies, which use only the current shop profile's claims). Drafts are given the business name when it differs from the location name. "Your answers" stays visible beside follow-up questions, without **Edit answers** until they're answered.

**Re-checked on production (deploy c663118c), same test task:** **Write a draft** produced a draft with no follow-up questions. It names the business ("SMEAssistant UAT cb1419df") and uses the typed claim ("open since 2020"). The draft was not confirmed, copied or exported.

Two things seen during the re-check, not changed:

- Kinnso's follow-up questions are kept only in the open page. After a reload the task card still says **Needs details**, but the task page shows the saved answers and **Write a draft** instead of the questions. That path still works.
- Once a draft exists, the task page moves to the confirm step, which doesn't show "Your answers". They come back when the draft is edited.

## Test cases

| ID | Journey step | Steps | Expected | Result |
|---|---|---|---|---|
| OJ-01 | Sign in | Open a workspace URL signed out; sign in with Google in the in-app browser | Lands on Today | **Fail (env)** — first attempt left a blank tab and no session; second attempt worked |
| OJ-02 | Today | Open Today | One next step, why, ask box, month counts | Pass, with copy issues (F-11, F-13) |
| OJ-03 | Today → task | Press **Open task** | Task opens promptly with feedback | **Partial** — over 1 s with no loading feedback (F-12) |
| OJ-04 | Why this? | Expand **Why this?** | Plain reason, source and date | Pass; evidence is 8 weeks old with no freshness note (F-07) |
| OJ-05 | Answer task questions | Type three answers, **Save inputs and generate** | Answers saved, draft appears | **Fail** — answers saved; draft failed after ~55 s (F-01) |
| OJ-06 | Retry draft | **Reload draft and run status**, then **Generate a draft** | Draft appears | **Fail** — failed again after ~65 s (F-01) |
| OJ-07 | Error language | Read the failure message on the English page | English message | **Fail** — message is in Cantonese (F-02) |
| OJ-08 | Saved answers visible | Reopen the task after saving answers | Answers shown as saved | **Fail** — questions vanish, answers not shown (F-09) |
| OJ-09 | Tasks list | Open Tasks | Task shows its real state | **Fail** — still "Recommended / Start" after answers and two failures (F-05) |
| OJ-10 | Finished work | Look for the completed review-reply task | Findable in Tasks or Results | **Fail** — not in Tasks or Results (F-08) |
| OJ-11 | New task | Open **New** | Clear choices, start quickly | **Partial** — confusing labels, start button far down on phone (F-10) |
| OJ-12 | Ask Kinnso | New conversation → "What should I do first?" | Plain, readable answer | **Fail** — raw `**`, `ev:9`, `state: ready` shown (F-03) |
| OJ-13 | Kinnso knows answers | Ask after answering the task's questions | Kinnso uses the owner's answers | **Fail** — asks for them again (F-04) |
| OJ-14 | Shop facts | Business → Seats, hours and other facts | Facts typed in tasks appear | **Fail** — "No confirmed facts yet" (F-04) |
| OJ-15 | Results | Open Results | Shows change, or how to get it | **Partial** — no rescan button, 25 % coverage unexplained (F-06) |
| OJ-16 | Notifications | Open the bell | Recent, relevant, current wording | **Fail** — "approved / exported / deliveries" wording; no failed-draft notice (F-14) |
| OJ-17 | zh-HK register | Today and a task in zh-HK | One consistent Cantonese register | **Partial** — task and follow-up text in formal written Chinese (F-15) |
| OJ-18 | Desktop layout | Today and a task at 1440 px | Sidebar layout, same content | Pass |

## Findings, ranked

**P0 — blocks the core job**

- **F-01 Task drafting fails on production.** Two tries on the FAQ task, ~55 s and ~65 s, no draft. Server returned `state: failed` (first `provider_usage_pending`, then an unmapped reason). Ask Kinnso answered in 29 s, so the AI service is up. Likely cause: the draft run allows 45 s of model time (`AGENT_LLM_OPTIONS.timeoutMs`) inside a 60 s route (`maxDuration`) while asking for up to 4,000 JSON tokens. No runtime log line was written for either run, so neither the owner nor the team can see why.
- **F-02 Wrong language on API errors.** `runAction` sends no locale, and `/api/*` requests do not get `x-sme-locale`, so `localeFrom` falls back to zh-HK. English and zh-TW owners see Cantonese errors, and the run's `locale` (used in the prompt context) is zh-HK for them too.

**P1 — confusing or wasteful**

- **F-03 Kinnso answers show raw markdown and internal codes.** Replies render as plain text (`message-bubble.tsx`), so `**bold**` and `- ` appear literally; the prompt asks for `ev:N` citations, and answers also leak `state: ready`, "action page", "authorised person".
- **F-04 Facts don't travel.** Phone, booking method and hours typed into a task are not offered to the shop profile, Kinnso asks for them again, and Business still says "Seats, hours and other facts: To do".
- **F-05 Task list hides real state.** After answers and two failed drafts the card still says Recommended / Start. It should say Continue and show "Draft failed — try again".
- **F-06 Results is a dead end.** "Scan again later" without a button; 25 % coverage with no "connect Instagram to check more" path; Google shows connected but no prompt to rescan.
- **F-07 Old evidence isn't flagged.** The next step rests on a scan from 16 Oct (8 weeks); nothing says so or offers a fresh scan.
- **F-08 Finished work disappears.** The completed review reply is only on Today's follow-up card; Tasks has no Done view and Results doesn't show what the owner did.
- **F-09 Saved answers vanish.** After saving, the three questions disappear and nothing shows the saved answers.
- **F-10 New task is hard to start on a phone.** Cards labelled "Your idea" the owner never had; example text about a lunch set on a review-reply task; required inputs shown as warnings although the scan has the reviews; **Start writing** far below.

**P2 — polish**

- **F-11** Today's follow-up card: "Independent verification is pending; an owner statement does not confirm publication or improved results" — legal tone for an owner.
- **F-12** No loading feedback when opening a task (>1 s).
- **F-13** "1 tasks"; tab titles "Action" and "New action" instead of Task.
- **F-14** Notifications use retired wording ("Version 3 approved", "approved deliveries", "exported", "Upgrade for unlimited deliveries"); in-app list sits below two near-identical email sections.
- **F-15** zh-HK mixes spoken Cantonese UI with formal written task and follow-up text (e.g. 「準備好後返回這三項人工核對」).
- **F-16** Task page shows four draft buttons at once (Save inputs and generate, Ask Kinnso to revise, Generate a draft, Save manual edits) and says "agent"; the brand profile has Save before any change and two date formats.

## Practical fixes (small, high return)

1. **Make drafting finish** (F-01): stream or shorten the draft (smaller `maxTokens`, split FAQ into per-question calls), raise `maxDuration` where the plan allows, log a structured line for every failed run, and map every failure reason to owner copy.
2. **Send the page locale with every workspace API call** (F-02): one header in `lib/workspace/client.ts`, plus a test that an English page gets English errors.
3. **Render Kinnso replies as safe markdown and hide ids** (F-03): bold, lists, line breaks; drop `ev:N` from prose (the Evidence panel already shows sources); add a prompt rule against internal states and ids.
4. **"Save to shop facts" everywhere** (F-04, F-09): after a task's answers save, show them and offer "Also save to shop profile" (one tap, owner-confirmed, guardrail 14 intact); prefill matching questions from confirmed facts.
5. **Truthful task cards** (F-05): Continue / Draft failed / Draft ready states in Tasks and Today.
6. **Next step on Results** (F-06, F-07): scan age, a Scan again button (paid gate unchanged), and "what we couldn't check and how to fix it".
7. **Done tab** (F-08): finished tasks with date and what was copied.
8. **Copy sweep** (F-11, F-13–F-16): glossary terms in notifications, Cantonese register for task templates, singular/plural, tab titles.

## Ideas that add value as the product grows

- **Shop memory.** One confirmed-facts store that every task and Kinnso reads, built up by one-tap saves from answers. Each new task needs fewer questions, so the product gets faster the more it is used.
- **Weekly plan.** The owner says how much time they have ("30 minutes a week"); Today becomes a short weekly plan of 2–3 tasks that fit, with a Sunday email or WhatsApp digest.
- **Review inbox.** With Google connected, new reviews arrive as reply tasks automatically, batched once a week; the owner confirms each reply. This is the most frequent, lowest-effort, highest-trust job.
- **Chat to task in one step.** When Kinnso writes a draft in chat, "Save as task draft" puts it on the task page as a version, ready to confirm (the Make-this-a-task step from #206 is the start).
- **What you did this month.** A Results section of owner effort only (replies written, posts confirmed, facts added) — counts of what the owner did, never claimed results, per the 2026-10-26 decision.
- **Coverage builder.** Each missing source (Instagram, website, Google) as a one-step card with how much more Kinnso could check after connecting it, then an automatic rescan.

## Later follow-up — 2026-12-22

Both items left open after the #219 production re-check are addressed on `main` at `6ec5e2af`:

- Kinnso's follow-up questions survive a reload. The task reads `facts_needed` from the latest successful run when its state is `needs_input`, then falls back to the required missing inputs as before.
- Saved answers stay visible while a draft waits for confirmation or has been approved. The confirm and approved steps show the read-only answers section without the edit or save controls; the existing change-draft action remains the way back to Edit.

These code paths are on the serving commit. Hosted UX acceptance of the two follow-up items has not been re-run.
