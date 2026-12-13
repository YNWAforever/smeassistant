# Guided promotion pilot

Use this [blank facilitator workbook](Studio-campaign-pilot.xlsx) for four verified owner-operators in Hong Kong and four in Taiwan. A facilitator observes each owner using their own phone. The aim is to see who uses the work and comes back for another task.

## What to prepare

Before inviting participants, complete the [release rehearsal](../../integration/DEPLOY.md) with isolated test identities. Check that the campaign opens only in the pilot workspaces. Leave live posting, mail, billing and scheduled work off during rehearsal. Record fixture results separately.

After separate authorization for the study, recruit shops with a genuine offer due within two weeks. Ask each owner to bring a comparable past example and confirm the offer, dates, price if applicable, terms and branch. Agree on two observation windows. Get consent before observing the session or recording outcomes. Use the shop’s own booking or order channel and currency. An owner may ask for WhatsApp or LINE wording. This flow does not send messages.

Make a separate, access-restricted copy of the workbook. Use its assigned study codes and location aliases. Keep personal contact details, customer messages, credentials, raw chats and signed URLs out of the workbook. Never put participant observations in source control.

## First session

1. Ask the owner what they would do anyway and what happened in a comparable period. Record the baseline and time window on **Sessions**.
2. Follow **Test order** on **Sessions**. In each market two owners start with ordinary Studio and two with the guided brief. Use the same software revision and two comparable offers. Start a fresh draft each time. Time both tasks from the first request until the owner considers the copy usable. Use the same coaching rules in both conditions. Record active editing time, repeated facts, factual corrections, assistance and any reason for stopping separately in the restricted notes.
3. In the guided condition, start on **Today → Promote an offer**. The owner chooses one confirmed offer and one Instagram caption or Google Business post. Let them check the shop facts, supply a goal, add an audience and booking instruction if useful, and choose a voice if one is missing.
4. Have the owner prepare the draft and request one wording change with **Refine in chat**. Reopen the conversation. Ask them to identify the version they want, review the text and confirm that the commercial facts still match.
5. Let the owner choose whether to approve that exact version, copy it or download it. Record the approved version reference, approval time and first export time separately. Only the first qualifying delivery of an approved version counts toward the allowance. A server receipt can count even if the device refuses the clipboard. Leave actual use unknown until the owner can say where they used it.
6. After a successful copy or an initiated download, Studio and Today share one question for the version. **I posted it** records a self-report. **Not yet** dismisses the question. **Later** defers it for 24 hours. The owner can still choose **Report posting** in Studio. For a mistake, **Correct report → Withdraw reports** withdraws all posting reports for that task, including earlier versions. Check that the status returns to unknown and reconcile the study notes. No automatic publication or sales attribution takes place.

## Two business cycles

**First cycle.** On **Sessions**, record actual use, where the approved output appeared and the source. Use one **Results** row per owner per cycle. Enter the start and end dates, count unit, source and coverage. Keep enquiries, bookings or orders, redemptions and visits moved from another date distinct. A verified zero stays zero. Leave unknowns blank, including results without a clear source or time window. Ask whether the owner would repeat, change or stop, and why. A sourced qualitative outcome with dates and a decision can qualify.

**Second cycle.** Before prompting, check whether the owner independently started different work after both exercises and within the agreed cycle. Timestamp the start and any prompts in the restricted notes. Exclude assignments, retries, revisions, repeat exports and replies to the posting check. Leave ambiguous cases out of the numerator. Repeat the outcome check and record changes in price, staffing, stock, availability or seasonality.

Record financial figures only if volunteered and covered by consent. The workbook calculates contribution on tracked completions as sales less direct costs and campaign spend, in HKD or TWD. Keep currencies separate. Baseline demand and moved bookings may overlap.

## Decision

Report ordinary Studio minutes minus guided minutes for each completed pair. Show completion rates, coaching and failures alongside the times. A five-minute median to usable guided copy is a usability target.

Count each owner once per criterion across both cycles. Keep all eight in the denominator, including dropouts. Report Hong Kong and Taiwan out of four each alongside the combined counts. Check the **Decision** sheet against the session notes.

| Criterion | Minimum |
| --- | --- |
| Used the approved output, with where it was used | 5 of 8 |
| Reported an outcome and decided what to do next | 4 of 8 |
| Started another task unprompted | 3 of 8 |

Proceed only if all three criteria hold and the safety checks pass. Stop immediately on wrong-shop data, an invented commercial fact, unauthorized activity, duplicate charging or unresolved usage. For low use, check draft quality and delivery friction. For low follow-up, review timing and wording. For low repeat use, interview owners about their next task. These eight observations offer directional evidence and cannot establish incremental profit or global demand.

## Local fixture evidence · 13 December 2026

The initial eight [campaign browser cases](../../../e2e/acceptance/studio-campaign.spec.ts) passed in local Chromium with retries disabled. The ordinary Studio baseline had already passed the starter, send and reload check. The campaign cases covered the unlisted owner, workspace viewer, scoped manager and editable briefs in English, Hong Kong Chinese and Taiwan Chinese at 390 and 1440 px.

| Test shop | Approved version 2 | Posting check |
| --- | --- | --- |
| Hong Kong · HK$88 · Google Business | Copy twice, then download | Deferred with **Later**, then reported in Studio |
| Taiwan · NT$180 · Instagram | Download twice, then copy | Reported on Today in a second tab and checked in Studio |

Both clipboard and file text matched the approved wording. Approval used no delivery allowance. All three exports together counted once per shop. No posting report existed until the explicit answer. Withdrawal restored unknown status after reload without another reminder or charge. A separate case recovered a lost response with one fixture model call. A blocked clipboard still counted the receipt, created no reminder and allowed a download. **Not yet** left use unknown.

A follow-up Chromium run passed ten targeted cases with retries disabled. It repeated both market journeys, checking the booking instruction, original draft and requested revision in the fixture model’s input and checking decoded URLs for brief text. Eight additional cases covered a chat viewer, access revoked during review, an offer reconfirmed before submission, expiry with the same confirmed revision, two changes during generation, a pause and a rollback refusal.

The access checks used separate signed-in members. The offer and editing checks used real application writes in the disposable workspace. To isolate expiry, the fixture moved the validity window into the past. The server refused the open brief without generating. When a second tab changed the price or saved an edit during generation, the stale result never became current. Browser interception supplied only the paused-run and disabled-pilot responses for those two cases. Physical phone input, an actual deployment rollback and owner outcomes remain unverified.

## Historical rehearsal

The November rehearsal used a separate dialog and task page. Its local checks covered three languages, branch selection, manager and viewer access, and stale offers. The HK$88 Google Business post and NT$180 Instagram caption each downloaded twice with the approved wording intact and one delivery counted. The historical baseline passed 7,956 application and package tests, type checking, the production build and JavaScript budgets. Lint reported 14 warnings and no errors.

| Date | Earlier rehearsal record |
| --- | --- |
| 21 November 2026 | The protected preview used isolated sign-in, data and sample shops. The Taiwan Instagram practice version was approved with no download or usage recorded. The Hong Kong Google Business sample still awaited confirmation. Neither practice workspace had a model run. |
| 22 November 2026 | The protected update kept AI drafting, mail, billing, live scans and publishing off. The updated local rehearsal passed 213 focused tests and eight Chromium cases. A concurrent reconciliation test timed out. All 27 tests in its file passed in isolation. In-app role checks and a capped provider rehearsal remained open. |

Keep the private operational record separate. The [blank workbook](Studio-campaign-pilot.xlsx) is unchanged from `9c639de4`. The current inline flow requires its own protected rehearsal before enrolment.
