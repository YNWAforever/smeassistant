# Studio pilot field guide

Facilitator pack for four verified Hong Kong owner-operators and four in Taiwan. **Invitation and consent scripts are drafts. Enrolment stays on hold until the gates below pass.** Use the [study protocol](STUDIO-CAMPAIGN-PILOT.md), [blank workbook](Studio-campaign-pilot.xlsx), [deployment checklist](../../integration/DEPLOY.md#owner-studio-guided-promotion-pilot) and [reliability design](../../superpowers/specs/2026-12-14-studio-reliability-pilot-design.md).

## Release and enrolment gates

- **Dry run with fixtures.** On the exact candidate, start with isolated test shops, Auth and data. Keep AI paused initially and publishing, outgoing mail, billing, live scans and scheduled work off. Verify the approved-workspace gate and owner, branch-restricted manager, viewer, read-only chat and revoked-access cases. Check that a paused owner can edit the brief and open Tasks. Exercise stale offers, competing edits and an interrupted submission. **Check status** must be read-only, saved work must open, and generation must stay blocked while usage is unresolved. Only the owner can retry after settlement.
- **Protected rehearsal.** Require separate authorization and follow the deployment checklist. With a separately approved bounded model allowance, rehearse one generation and one revision per market using the HK$88 Google Business and NT$180 Instagram fixtures. Reload, review, approve, then compare copy and download against the approved version. Check zero deliveries at approval, one across repeated exports, and unknown posting until an explicit report. Exercise the shared reminder, clipboard failure and withdrawal. Keep fixture evidence separate from study results.
- **Rollback and phones.** Record the disposable flag-off result and the separately authorized switch on the protected preview. Confirm the starter disappears, open briefs cannot submit, new pilot download reminders stop, and ordinary Studio, existing Tasks, authorized review and export, and history remain available. Complete the physical phone checks below. Record candidate revision, dates, roles, rollback result, request/version references, attempts, deliveries, redacted timings and gate sign-off in the restricted rehearsal record.
- **Before any invitation.** Confirm release checks passed, no stop condition is open, the study and scripts have separate authorization, and the approved workspace list is agreed. Use a restricted workbook copy outside the repo, indexed by study code and location alias. Keep contact details, customer messages, credentials, raw chats and signed URLs out of it. Keep all consent and study records out of Git.
- **Wave gate.** Enrol one owner per market first. Review both first sessions and the safety, access, phone, approval and delivery evidence before clearing the remaining three per market. Keep the two observation cycles for each wave. Verify workspace and owner, a real offer due within two weeks, a comparable past example and two agreed observation windows. Obtain and log consent privately before observation or outcome recording.
- **Stop immediately** on wrong-shop data, a fabricated commercial fact, unauthorized activity, duplicate charging or unresolved provider usage or cost. Halt enrolment and the affected exercise, keep saved work available, and escalate to the authorized release operator for disablement and reconciliation under the checklist. Treat unknown usage as unknown. Resume only after reconciliation and renewed gate sign-off.

| Wave | Usual first | Brief first |
| --- | --- | --- |
| 1 · one per market | HK-01 | TW-02 |
| 2 · three per market | HK-03, TW-01, TW-03 | HK-02, HK-04, TW-04 |

**Usual first** means ordinary Studio then guided brief. **Brief first** reverses the order. Each market finishes with two of each. Keep the assigned codes and orders if someone stops.

## Script drafts

Before reading the consent script, explain the approved follow-up windows, who can access the records, how long they are kept and how the owner can withdraw. Confirm the owner understands, answer questions and record the consent decision, date and script version in the restricted study record. Record financial figures only if volunteered and covered by consent.

### 香港 · 粵語

**邀請稿**

> 你好，我哋想邀請你試用 Studio 嘅推廣文案功能。如果你間舖未來兩個星期有個已確認嘅優惠，可以用你自己部手機試兩個寫法，我哋會喺旁邊睇你點用。麻煩你帶一個以前做過、差唔多嘅推廣例子。我哋會同你約兩段跟進時間，問下你有冇用到文案、用喺邊，同埋之後會點做。參加係自願嘅，你可以先問清楚先決定。

**同意稿**

> 如果你同意，我哋會睇住你用自己部手機做兩個文案練習，記低用咗幾耐、邊度卡住同埋你需要咩幫手。之後會喺講好嘅兩段時間問你有冇用到文案、用喺邊、有咩結果，同埋下一步想點做。研究紀錄會用代號同分店別名。請唔好畀我哋客人嘅訊息、姓名、聯絡資料或者登入資料。金額可以唔答，如果你想提供，我哋會先問你同唔同意記低。AI 整出嚟嘅係草稿，你自己核對優惠資料，再決定批唔批、用唔用。Studio 唔會自動幫你出帖或者發訊息。你可以跳過問題，亦可以隨時停止參加。你有冇嘢想問？你同唔同意我哋觀察今次試用，同埋喺約好嘅兩段時間跟進同記錄結果？

### 台灣 · 繁體中文

**邀請稿**

> 您好，我們想邀請您試用 Studio 的促銷文案功能。如果店裡未來兩週有一檔已確認的優惠，想請您用自己的手機試兩種寫文案的方式，由我們在旁觀察。請準備一個以前做過的類似促銷案例。我們會和您約好兩個追蹤期間，了解您有沒有用到文案、用在哪裡，以及接下來打算怎麼做。參加是自願的，您可以先提問再決定。

**同意稿**

> 如果您同意，我們會觀察您用自己的手機完成兩個文案練習，記下花費的時間、遇到的困難和需要的協助。之後會在約好的兩個期間詢問您有沒有用到文案、用在哪裡、結果如何，以及下一步的打算。研究紀錄會使用代碼和門市別名。請勿提供顧客訊息、姓名、聯絡方式或登入資料。金額可以不回答，如果您想提供，我們會先徵求您同意再記錄。AI 產生的是草稿，請您自行核對優惠資訊，再決定是否核准或使用。Studio 不會自動發布貼文或傳送訊息。您可以跳過問題，也可以隨時停止參加。請問您有任何問題嗎？您是否同意我們觀察這次試用，並在約好的兩個期間追蹤和記錄結果？

## Physical phone checklist

Use physical iPhone Safari and Android Chrome with software keyboards in both `zh-HK` and `zh-TW`. Use disposable fixtures and locally available Traditional Chinese input methods, for example Cangjie or Sucheng for HK and Zhuyin for Taiwan. Record the IME actually used. Start with AI paused for editing. Use a saved fixture or the authorized bounded run to reach refinement and review.

1. From **Today → Promote an offer**, select a fixture offer and output. With the keyboard open, type into the goal, audience and booking fields. Compose words, change candidates, backspace, commit with the candidate bar or keyboard action, and edit punctuation and mixed Latin text. Candidate selection, including Enter/Done during composition where available, must preserve text and never submit or generate. Check that the focused field and next action can be reached by scrolling. Dismiss and reopen the keyboard and check the values.
2. In **Refine in chat**, repeat composition and candidate selection. Verify the composer stays visible and scrolling works. Compare the committed text with the intended wording. Send explicitly once in the authorized fixture flow and verify one submission. Check that the saved conversation and intended version reopen after reload.
3. Open review and check the version, primary action and close control before and after keyboard dismissal. Close review and verify focus returns to the invoking control. Confirm the draft remains intact. Record steps to reproduce any clipping, keyboard trap, lost characters, accidental send or focus issue.

Copy this blank matrix into the restricted rehearsal record. Add revision, test date, tester, phone model, OS/browser versions, keyboard/IME, result (Pass, Fail or Not run), failing step and redacted evidence for each row.

| Device/browser | App locale | Result |
| --- | --- | --- |
| iPhone / Safari | zh-HK | |
| iPhone / Safari | zh-TW | |
| Android / Chrome | zh-HK | |
| Android / Chrome | zh-TW | |

## Run the sessions and follow up

1. On the owner’s phone, ask what they would normally do and what happened in a comparable period. Confirm offer, dates, price if applicable, terms, branch, booking/order channel and currency. In **Sessions**, use the assigned **Study ID**, **Market** and **Test order**. Enter **Location alias**, **Business problem / goal**, **Intended period** and **Usual action / baseline**.
2. Use the same revision, two comparable offers, fresh drafts and the same coaching rules in both conditions. Let the owner try first and give neutral help only when needed. Time from first request until the owner calls the copy usable. Fill **Usual Studio minutes**, **Brief minutes**, **Help or repeated facts** and **Main friction / why stopped**. In restricted notes capture completion, active editing time, factual corrections and assistance separately. Leave an unfinished time blank.
3. In the guided task, start at **Today → Promote an offer**. Choose one confirmed offer and either an Instagram caption or Google Business post. Have the owner review the shop facts, set a goal, and add audience, booking instructions or voice if useful. Request one wording change via **Refine in chat**. Reopen the conversation, choose the intended version and recheck the commercial facts. Let the owner decide whether to approve it and copy or download it. Enter **Approved version ref** and log approval and first export times separately in restricted notes. After a delivery, **I posted it** is a self-report, **Not yet** dismisses, and **Later** defers for 24 hours. A mistaken report can be withdrawn via **Correct report → Withdraw reports**. Reconcile the record and return use to unknown if there is no remaining evidence.
4. **Cycle 1.** Ask where the approved output actually appeared and how the owner knows. Fill **Actually used?** and **Where used / evidence**. Approval, export and a delivery receipt leave actual use unknown. Ask what happened and whether they would repeat, change or stop, and why.
5. **Cycle 2.** Before any prompt, check whether the owner independently started different work after both exercises and within the agreed cycle. Log start and prompt times privately. Exclude assignments, retries, revisions, repeat exports and posting-check replies. Set **Second task unprompted?** to **Yes** only with clear evidence. Use **Unknown** for ambiguity. Repeat the outcome check and record changes in price, staffing, stock, availability or seasonality.
6. Use one **Results** row per owner per cycle, already assigned by **Study ID** and **Market · cycle**, in HKD or TWD. Enter **Period start**, **Period end**, **Count unit** and **Count source / coverage**. Use **Eligible capacity** where known. Keep **Bookings / orders**, **Completed** (including redemptions when that is the count unit) and **Moved from another date** distinct. For enquiries, use **Reported outcome (if qualitative)** with source and coverage or keep a separate count in restricted notes and summarize it in that field. Record an observed zero as zero and leave unknown counts blank. Use **Repeat**, **Change** or **Stop** in **Decision** and explain in **Why / what changes next**. A dated, sourced qualitative outcome plus a decision can count. If consent covers volunteered figures, enter **Tracked sales**, **Direct cost of completions** and **Campaign spend**. The workbook computes contribution when all three are present. Keep currencies separate and watch for overlap with baseline demand and moved bookings.

## Decision

Reconcile **Decision** with the session and cycle notes. Each owner counts at most once per criterion across both cycles. Keep dropouts in the denominator and report HK out of four, Taiwan out of four, and combined out of eight.

| Criterion | Combined minimum |
| --- | --- |
| Used approved output and identified where | 5 of 8 |
| Reported a dated, sourced outcome and made a decision | 4 of 8 |
| Started another task unprompted | 3 of 8 |

Report ordinary Studio minutes minus guided minutes for each completed pair, plus completion rates, coaching and failures. Five minutes median to usable guided copy is a usability target. Proceed only if all three thresholds and safety checks pass. The eight observations provide directional evidence about use and return, with contribution figures scoped to tracked completions.
