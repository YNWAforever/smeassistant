# Pilot observation log — sessions with the first owners

P23.3 needs one record per observed session, written the same day, in the same
shape. The goal is not a transcript; it is a defensible list of *where owners
hesitated*, so a repeat becomes a fix and a one-off stays a note.

## Local practice session

Prepare a blank [session record](#session-header) before handoff. To save a copy in your private notes, run `corepack pnpm pilot:local --observation-template "<path-to-new-file>.md"`. Use an existing folder and a new filename. If the filename already exists, open that record or choose another name. The worksheet puts the session fields first and links to the launcher commands, consent and task prompts, and cleanup steps lower in the same file. **Cohort week** is set to `local practice`. After the session, `corepack pnpm pilot:local --worksheet-check <file>` checks the filled record against this guide.

`corepack pnpm pilot:local --check` opens Playwright’s headless Chromium before it starts the local workspace. If the headless browser is missing, run `corepack pnpm exec playwright install chromium` in the pilot checkout. The check runs 14 public launch probes, including the closed Growth billing check. It follows the visible task links at a 375 px viewport, downloads the sample from the editor tab, uploads those bytes and checks a temporary decision pack against the browser’s deliveries. It also saves the weekly email preference on and off, checks both values after reload and verifies that the practice queue stays empty. It writes a blank worksheet in the session folder, refuses a second save with the same name and confirms that the unedited record is excluded from the tally. The launcher removes the pack and the worksheet during cleanup. For a separately authorised live photo edit, use the [photo handoff record](../ux/pocket-agents-n8n.md#record-an-observed-photo-handoff).

## Invite the owner

Ask one owner in person, before the day, and be plain about what they are agreeing to.

- **What it is.** A practice run of the tool that turns one week of their shop work into a short task list. Nothing is sent anywhere; the workspace runs on this laptop.
- **What you will do.** Sit beside them, time the tasks and write down where they hesitate.
- **What you will not record.** Customer names, orders, payments, screenshots of their own phone, or anything from a channel they did not open in front of you.
- **How they are identified.** A practice code stands in for their name and shop. Choose a code they are comfortable with, such as `practice-01`, not the shop’s real name.

The facilitator can use this Cantonese invitation when arranging the practice in person.

> 想約你試用 Kinnso OS，喺我部手提電腦用練習資料做兩件舖頭平時會做嘅事：整理一張相，同埋覆一則 Google 評論。你照自己習慣做就得。我會坐喺旁邊計時，記低邊一步要搵耐啲、邊度要幫手。我哋用你同意嘅代號做記錄，記錄留喺呢部電腦。你可以隨時叫停。如果你有興趣，邊日邊個時段方便？

Confirm three answers and write them under **Consent to observe** and **Owner code** in the [session header](#session-header): they agree to be observed, the practice code may stand in for them, and they know the record stays on this laptop. If any answer is no, do not run the session. The record check requires the consent value `yes`; a refusal is a normal outcome, not a failed session.

## Start the local practice

Before the owner arrives, run `corepack pnpm pilot:local --preflight` from the pilot checkout. It checks that the checkout’s Next.js CLI is readable, the selected local Docker endpoint is running in Linux container mode, `postgres:16` is cached, the practice JPEG is readable and development `.env` files are absent. Headed Chromium checks the sample preview at phone width, saves the JPEG using the same folder layout as the session, checks its bytes and clears the test download. From **Checking local practice prerequisites…** onward, press Ctrl+C to cancel and wait for **Practice preflight stopped** before retrying. If preflight reports a failure, follow the recovery instruction in the terminal. If it reports a development `.env` entry, move that entry out of the pilot checkout before retrying. This includes a link whose target is missing. The launcher checks again just before starting Next.js and clears the local setup if a new entry appears. A missing Next.js CLI can mean you are outside the pilot checkout or its dependencies need installing. **Practice preflight cleanup incomplete** identifies what still needs attention and prints the folder path if removal failed.

Run `corepack pnpm pilot:local` from a terminal that stays open for the session. For a phone-width layout in desktop Chromium, run `corepack pnpm pilot:local --mobile` and record **operator laptop, 375 px** in the Device field. The terminal reports the temporary database, local services, browser and sign-in steps as they start. Each run keeps the verified Docker socket or explicit host for its database commands and cleanup. With a named loopback TCP context, it keeps that context to use its saved TLS settings. Leave the context’s endpoint settings in place until cleanup finishes. Wait for **錦汶館 is open in Chromium** before handing over the browser. The launcher gives this cue after **錦汶館 → 今日** loads and shows **回覆評論** and **待辦** for the practice shop. Record `opened for the owner` under **How Today was reached**. The next line prints **Session ready at** with the time in `Asia/Hong_Kong`, for example `Session ready at 2026-11-25 20:45 HKT`. Start the stopwatch then and copy that value into **Date and handoff time**; it is already in the format the worksheet check accepts. The terminal prints both the future download path and the path of the bundled practice JPEG for the file picker.

To cancel the session launcher, press Enter or Ctrl+C from **Checking local practice prerequisites…** onward and wait for **Practice ended**. **Stopping practice** confirms cancellation is underway. If terminal input closes before handoff, the launcher reports **Practice startup failed** and clears the session. Reopen it from a terminal that stays available. If Chromium closes during startup, **Chromium closed before owner handoff** means you can retry after cleanup. If a prerequisite check fails, the terminal gives a recovery instruction followed by **Practice ended. Local practice setup was cleared before Chromium opened.** For failures later in startup, **Practice startup failed** names the stage or check that stopped handoff. If the workspace starts but a page keeps returning a 404, or compilation stalls during startup, stop the session and rerun the session or `--check` with `SME_TEST_WEBPACK=1` set in the same terminal so the workspace uses the webpack bundler instead. `--preflight` never starts the workspace, so that setting has no effect there. Wait for **Practice ended** before retrying. **Practice cleanup incomplete** names the resource that still needs attention, including a session database whose removal failed before Chromium opened. If Next is already running in the same checkout, wait for **Practice ended** from the rejected attempt and let the existing server stop before retrying.

The bundled JPEG is a resized copy of Misaochan’s *Hainanese chicken rice.jpg* with camera metadata removed. [Original on Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Hainanese_chicken_rice.jpg) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

## Practice prompts and timing

Explain that the dish photo is a sample provided for this exercise. Ask for consent before handing over the signed-in browser or starting the timer.

> 「我哋想睇吓 Kinnso 邊啲步驟易用、邊啲位會卡住。呢個係練習，會用一張練習相同埋模擬草稿。你可以隨時停低。我會用一個代號記低你喺邊一頁停咗、試過啲咩，同埋幾時完成。你同唔同意我咁樣觀察同做筆記？」

If the owner declines, close the practice session. After they consent, show the sample photo, read the first task prompt and start one stopwatch when you hand over the browser. Keep it running through help, the photo handoff and the review task. Give the owner time to choose where to go. Record what they tried and any help you gave, including help you offered before they asked.

Reading the standard prompts, showing the sample and handing over Today are part of the setup. A `hint` includes pointing to a button, naming the next screen or telling the owner where to find the download. Record `facilitator acted` if you operate the browser or file picker for the owner. Add the step and elapsed time to the hesitation table, then record the highest level of help for each task in the footer.

> 「假設你想執靚呢張餸相，你會喺邊度開始？」

The photo-editor link opens a separate tab marked **相片編輯練習**, with the sample photo above **下載練習相**. Let the owner find the download link and return to the original Kinnso tab. In **相片工具**, **將整好嘅圖上載到舖頭素材庫** opens the Assets upload dialog with the current location selected. The terminal prints **Practice photo saved** after it verifies the saved bytes match the bundled JPEG. Use the path below that message if the owner needs help locating the download in the file picker. If the terminal reports **Practice photo save failed** or the saved file has been moved, reopen the editor if needed and choose **下載練習相** again. Wait for a new **Practice photo saved** message before using the path. If the download is still unavailable, help the owner select the bundled JPEG using the fallback path in the terminal. Keep the same timer running and record any help you give.

> 「而家張相已經整好。你試吓上載返 Kinnso，配一段帖文，再複製你最後想用嗰段。」

If the owner closes the upload dialog before submitting, **加相或餐牌** reopens a blank form for the current location. If Kinnso says it could not confirm the upload, retry **上載** in the open dialog with the same file, location and description. If the first upload already saved, the retry opens that same card. If Kinnso rejects the file, the error appears beside the picker. If Kinnso says it could not confirm the **確認使用權** save, leave the description in place and retry the same button. If the earlier save already took effect, the retry uses that confirmation. If the card reports that the saved rights or description changed, reload and review the photo before deciding again. If the connection drops at **開始寫稿**, use **重試** to open the task with the same photo and objective. When the photo is unavailable, follow **相片同餐牌** to choose another approved photo. If the connection drops while saving the caption inputs, retry **儲存資料並重新生成** with the same photo and description still in the form. If Kinnso says the generation outcome is uncertain, use **重新讀取草稿與執行狀態** to check for the saved draft before deciding whether to generate again. Keep the same stopwatch running and record any help.

Watch whether they find the editor link and the route back to Assets, confirm they have permission to use the photo on the card Kinnso opens after upload, find the caption link on the approved photo card, review the selected photo and its description, and copy the approved version. The practice browser shows the handoff tab locally and blocks external traffic. It uses temporary local storage and canned drafts.

For a second task, ask whether they can find the review, edit the draft, save the edit as a new version and copy the approved reply.

> 「有客人話好鍾意你哋嘅雞飯。你試吓用 Kinnso 草擬一個回覆，改到啱你口吻，再複製你最後想用嗰個版本。」

If Kinnso says it could not confirm a manual save, use **安全載入最新狀態** and compare the saved text with the text still in the editor. If both match, choose **用已儲存嘅第 2 版**, using the version shown. If they differ, let the owner decide which edits to keep. If Kinnso says it could not verify confirmation, check the displayed version and use **確認呢一版** again for that same draft. Record approval when the confirmed version and **複製** are available. If the dialog reports that the draft version changed, choose **繼續審閱**, review the latest draft in **紀錄** and confirm it from the writing tab. Record any help and keep the same stopwatch running.

Record the first time each milestone succeeds in `mm:ss` from handoff. For a repeat or retry, record what happened in the hesitation table and keep the first successful time. Time a successful copy when **已複製第 2 版** appears beside Copy, using the version shown on the task. The confirmation stays after the toast fades and works for a successful retry too. If Kinnso says Copy did not finish, use **複製** again for the same version and time the successful cue. If the clipboard is refused, **下載文字檔** appears beside Copy. Time a local download at **Practice text saved** with the version’s filename, including from a second Kinnso tab. The launcher reads the downloaded file and verifies that the named copy matches Chromium’s bytes before printing the path. Open that path during the session if you need to check the saved text. The copy is removed when practice ends. Wait for it before ending the session if the owner is still completing the download. If Kinnso shows a download error beside the button, check the version it names and use **下載文字檔** again. Do the same if the terminal reports **Practice text save failed** for that filename. Keep the same stopwatch running until the save succeeds. For an enrolled session, use the browser’s download completion. In the footer, record the earliest successful delivery and the session end time and reason.

For a local practice record, assign a code such as `practice-01` and enter `local practice` under **Cohort week**. Keep the observation outside the enrolment CSV and G2 counts. For an enrolled session, use the owner code in the cohort’s enrolment CSV and that cohort’s enrolment week, so every record from the cohort joins one set even when a session happens later. Record help given during the task in the worksheet and keep the original `onboarding_help` assignment.

## Rules

1. **Pseudonymous only.** Use a practice code for local sessions and the enrolment CSV’s owner code for cohort sessions. Record only the code.
2. **Write within the session's day.** A log written a week later records the operator's theory, not the event.
3. **Record what happened, then what you think.** Keep the two columns separate; an interpretation typed into the facts field is how a guess becomes evidence.
4. **One row per hesitation or moment of help.** If neither occurs, record one row saying so. Add rows as needed and keep the numbers in order; the checklist accepts any number of rows.
5. **Record handoff time in `Asia/Hong_Kong`.** Measure each event from handoff with the same stopwatch.
6. **Keep sensitive material out of the worksheet.** Omit passwords, magic-link URLs, session cookies, customer data, weekly email content beyond the task title, and practice captions or replies. If a screenshot is needed, redact it first and store it beside the dated decision pack. The checklist flags any link or credential word in a recorded value, so delete it and keep the details in private storage.

## Session header

| Field | Value | Prompt |
|---|---|---|
| Owner code | | `practice-…` for a local session, or the enrolment CSV’s `owner_code` (2–32 letters, digits, `_` or `-`) |
| Market / locale | | HK · zh-HK / en |
| Industry | | 餐飲 / 零售 / … |
| Device | | owner's phone / operator laptop / operator laptop, 375 px / both |
| Date and handoff time | | YYYY-MM-DD HH:mm HKT |
| Operator | | initials |
| Consent to observe | | yes / no (if no, stop here) |
| Cohort week | | `local practice`, or the cohort’s enrolment week as `YYYY-Www` so one cohort’s sessions form one set |

## Hesitation rows

| # | Elapsed (`mm:ss`) | Screen | What the owner did (fact) | Help given | What it might mean (interpretation) | Repeat? | Owner's own words (translated, quoted) |
|---|---|---|---|---|---|---|---|
| 1 | | | | | | | |
| 2 | | | | | | | |

In the **Repeat?** column, mark `first time` or `seen again (n)`. Count each session once per pattern when you aggregate the notes. Record any hesitation or help involving a conditional control here, and reference the row from [Conditional controls](#conditional-controls).

## Task milestones

Use the visible cues below to time each milestone. Fill the outcome for every row when the session ends.

- `mm:ss` is the first successful time from handoff. For an approved delivery, also record the owner’s method and displayed version, such as `copy, v2` or `saved file, v3`.
- `unfinished` means the owner had access to the screen or control for this step and stopped before completing it. Use it if they got stuck, skipped the available step or let the facilitator complete it. Record any help in the hesitation table. If the owner later succeeds, enter that elapsed time.
- `not reached` means the task was offered and the owner never got as far as the screen or control for this step.
- `not shown` means the session ended without offering the task.

For example, if an upload fails and practice stops there, mark **Photo uploaded** `unfinished` and **Photo usage rights confirmed** `not reached`. If the review task was skipped, mark its rows `not shown`. If the facilitator supplies the bundled JPEG after a failed download, record the help, mark the download `unfinished` and continue timing the upload. Use a delivery method and version only for a successful owner delivery.

| Milestone | Elapsed or outcome | Delivery method and version | What to look for in practice |
|---|---|---|---|
| Photo editor handoff tab opened | | — | **相片編輯練習** opens in its own tab |
| Practice photo downloaded | | — | **Practice photo saved** appears in the terminal |
| Assets upload dialog opened | | — | The file picker is available in **加相或餐牌** |
| Photo uploaded | | — | Assets opens the uploaded photo’s card |
| Photo usage rights confirmed | | — | The card shows confirmed rights and offers the caption link |
| Caption objective form opened | | — | **寫一段 Instagram 帖文** appears after using the link on the photo card |
| Caption photo and description shown | | — | **開始寫稿** opens the task with the selected photo and description ready to check before generation |
| Caption version ready to review | | — | The saved caption appears with its version number in the review panel |
| Caption version approved | | — | The version is marked confirmed and **複製** is available |
| Approved caption delivered | | | **已複製第 … 版** or **Practice text saved** for the caption file |
| Review task opened | | — | **回覆評論** opens in the task details |
| Review draft ready to edit | | — | **生成草稿** produces a saved reply with a version number and **改呢一版** |
| Review edit saved | | — | The review panel shows the revised reply under a new version number |
| Review reply version approved | | — | The version is marked confirmed and **複製** is available |
| Approved review reply delivered | | | **已複製第 … 版** or **Practice text saved** for the reply file |

### Conditional controls

At the end of the session, record whether these controls appeared during the owner’s normal use. Mark `available` if you saw the control even when the owner needed no help. Mark `unavailable` if you observed the relevant task and the control stayed absent, or if the task was skipped or the step never reached. Mark `unknown` if you lost sight of the screen or the notes are unclear. For an available control, record the first elapsed time you saw it if you have that time. Reference any related hesitation or help rows.

| Task and control | Opportunity | First seen (`mm:ss`) | Related row or note |
|---|---|---|---|
| Caption, **下載文字檔** after Copy cannot use the clipboard | | | |
| Review reply, **下載文字檔** after Copy cannot use the clipboard | | | |
| Review reply, **安全載入最新狀態** after a save could not be confirmed | | | |

## Session footer

Stop the stopwatch when the tasks end. If the owner is willing to talk, ask these questions before suggesting next steps. Use the first question if they saw a draft, even if they stopped before delivery.

> 「如果係你間舖，你會點用頭先整嗰段文字？有冇嘢要先改或者核實？」
>
> 「下次遇到類似嘅工作，你會點做？」

Keep the answers brief and omit customer details. Record them as the owner’s stated plans. The milestone table records what the owner actually completed in the session.

For each task, record the last milestone the owner completed before the first hint or facilitator action. Use the milestone name and elapsed time, and cite the first help row. Enter `none before help` if help came before any milestone. If the owner received no help, use their last completed milestone, or `none completed`, followed by `no help given`. Use `not shown` if you skipped the task. Use the observed order when help and a milestone share the same stopwatch time.

For example, if the owner uploads the photo, then needs a hint to find **確認使用權**, record the upload as their last independent milestone. If they go on to copy the approved caption themselves, record that delivery and keep the earlier hint in the footer.

| Field | Value | Prompt |
|---|---|---|
| How Today was reached | | `opened for the owner` in local practice / `independently` or `with help` if observed during onboarding / `not reached` |
| First successful approved delivery by the owner | | Earliest owner delivery above, with task, method, version and elapsed time / `not reached` |
| Highest help during photo and caption | | `none` / `hint` / `facilitator acted` / `not shown` |
| Independent progress during photo and caption | | Last milestone before help and first help row, or the no-help outcome above |
| Highest help during review reply | | `none` / `hint` / `facilitator acted` / `not shown` |
| Independent progress during review reply | | Last milestone before help and first help row, or the no-help outcome above |
| Session ended | | elapsed time and reason, such as finished both tasks or owner chose to stop |
| Turned on the weekly email? | | yes / no / not shown |
| Photo handoff | | owner downloaded the practice sample / facilitator supplied the bundled photo / owner returned with a live edited image / none |
| Last photo step reached | | Last photo or caption step observed and its outcome, or `not reached` / `not shown` |
| Last review step reached | | Last review step observed and its outcome, or `not reached` / `not shown` |
| How the owner would use the output | | Intended use and anything they would change or check first, or `not asked` |
| How they would handle a similar task next time | | Their stated next step, or `not asked` |
| Anything the owner asked for that we do not have | | free text |
| Follow-up promised | | none / the specific thing, and by when |

## End the local practice

Record the session end and last step reached in the footer. Keep only the pseudonymous worksheet.

1. Press Enter in the terminal or close the original Kinnso tab. Closing the photo-editor tab returns to Kinnso. If the original tab crashes, the launcher loses terminal input, or the local workspace process exits, cleanup starts automatically. **Practice ending** identifies what triggered cleanup. If the session ended unexpectedly, note that cue in the footer alongside the last step you observed. After handoff, a tab crash, terminal input failure or workspace exit returns status 1 even when cleanup succeeds. Enter and a normal tab close return status 0 when cleanup succeeds. **Practice downloads still unconfirmed when ending** names any unfinished download attempts. Mark the milestone `unfinished` if the owner had yet to complete it. Keep the original time if the owner already completed the milestone, including a successful Copy before a text download. Before the handoff cue the launcher warms the pages the owner will click — 今日, 任務 and one task, a new task, 業務 and 素材, Settings and Billing — and prints **Warmed N session pages**. Wait for that line: the local dev server compiles a route on its first visit, and a cold page can sit blank for minutes while the rest of the app stays fast. If the line names pages that stayed cold, reload those once before handing over; otherwise hand over as soon as the 錦汶館 cue appears.

The terminal then prints **Session window** with the ready and end times in `Asia/Hong_Kong`, so copy the end time into **Session ended** and add the reason. The same line names the worksheet check to run next.
2. The launcher closes any in-progress photo upload during cleanup. Before starting another session, wait for **Practice ended**, which confirms removal of the temporary database, practice uploads, downloaded JPEG and text exports. If you see **Practice cleanup incomplete**, the launcher names any local fixture that needs attention and prints the exact path of a download folder it could not remove. Use that path to locate the leftover practice files. For a database cleanup failure, the message includes the generated Docker container name and the full ID when available. Check the reported name and ID against Docker before removing only that fixture. The container label `com.sme-scanner.integration` has value `neon-postgres` and `com.sme-scanner.integration.database` has the matching `sme_neon_it_<suffix>` name. The headed launcher suppresses Next’s request and development log files. The automated `--check` run retains diagnostics for troubleshooting.
3. Before ending the day, run `corepack pnpm pilot:local --worksheet-check "<path-to-the-record>.md"`. It reports the session’s milestone and conditional-control counts and lists any unanswered row, unknown outcome, missing consent, missing time or shape difference from this guide. Exit status 1 means the record still needs work. Add `--json` for the same result as JSON. The check reads the record only; it does not judge whether the notes are accurate.
4. If anyone used Copy, replace the practice text on the system clipboard with a harmless word and remove the practice entries from clipboard history if enabled. Remove any practice files saved elsewhere.

## If the record was not written the same day

A local practice record is only evidence if it was written during the session. If a session happened and the record is still blank, do not fill it in from memory afterwards: the timings would be reconstructions, and a set built on them would overstate what was observed.

- **Notes exist** (a stopwatch, photos of the worksheet, messages to yourself during the session): fill the record and mark each value that is not a direct reading, for example `~06:30 (reconstructed)`. The check accepts it, and the tally counts the session, but say so when you discuss the set.
- **No notes:** the session cannot join the set. Run the observation again with the same or another owner, and keep the blank record where it is as a reminder of what was missed.

Either way, record why it was late in **Session ended**, so a reader of the set can tell a same-day record from a reconstructed one.
## After ten sessions

Review local practice and enrolled sessions in separate sets. Use one worksheet per consented session, identified by the owner code and handoff time. A retry inside that session belongs to the same worksheet. P23.3 uses the enrolled onboarding sessions. A record has to pass `--worksheet-check` before it joins a set, so the tally is built from complete records rather than from whatever was written.

For each recurring pattern, name the screen or control and the behaviour the notes show. Review every worksheet in the set for that pattern.

Start from `corepack pnpm pilot:local --worksheet-tally "<folder>"`. It reads every saved record in an existing folder, checks each one against this guide and prints one table per set with **Reviewed**, **Available**, **Unavailable** and **Unknown** for every milestone and conditional control. It also totals the hesitation rows and their repeat marks. Records that fail the check are listed separately and left out of the counts, so fix those first. A second record with the same owner code and handoff time is treated as a copy, listed as a duplicate and left out, because one worksheet covers one session. The hesitation line counts rows, so “seen again (2)” adds one to *seen again* and reports its repeats separately; use the notes for the pattern itself. Each set header also shows how many records it holds against the guide’s ten. Add `--json` for the same tables as JSON.

- For a conditional control, use the worksheet’s recorded opportunity. The tally copies it directly.
- For a milestone, the tally marks the opportunity `available` when it has a successful time or is `unfinished`, and `unavailable` when the step was `not reached` or `not shown`. Older worksheets may use `not reached` for an unfinished step, so check their dated notes before classifying them.
- Mark a milestone `unknown` yourself when the notes leave the opportunity unclear, even though its recorded outcome looks definite. Add that count to the tally. The tool cannot read the notes.
- Add **Showed the pattern** yourself from the hesitation rows and notes. The tally reports hesitation rows and repeat marks but does not decide what counts as the pattern.
- Count a worksheet at most once for the pattern even when several attempts show it. Use the observation and help notes for evidence and retain a private reference to the matching worksheet rows.

| Session set | Step or control and observed pattern | Reviewed | Available | Unavailable | Unknown | Showed the pattern | Decision and verification |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

Available, unavailable and unknown add up to reviewed. Showed the pattern is a count within available. For example, in a fictional set of ten practice sessions, **下載文字檔** appeared in four sessions, was absent in five, and was unclear in one worksheet. In two of the four sessions where it appeared, the owner needed a hint to locate the saved file. One owner needed the hint on two attempts. Report two of four with one unknown, and record the issue as a candidate.

Within each set of ten sessions, one occurrence is a note and two make a candidate. At three or more, name the fix and the test or check that will verify it. Raise product decisions with the product owner.
