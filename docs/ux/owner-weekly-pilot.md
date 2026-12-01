# Kinnso OS • From a weekly owner task to 100,000 active owners

## The first commercial decision

Start with independent HK cafés and restaurants. Ask one question in the pilot: **will the person who runs the shop come back on their own to finish a second useful job?** Use a real unanswered Google review for the first job. An owner can compare it with a draft, edit it, approve a specific version, and copy the reply for use in Google. Where offer promotions are enabled, a confirmed, unexpired offer gives owners another reason to return when the review queue is quiet.

Define the long-term target as **100,000 distinct verified owners completing a qualifying task in the preceding 30 days**. Keep a separate count of active locations and paying workspaces. A group owner with three shops is one owner. A scan, a sign-in, an AI generation and a second copy of the same version do not qualify. Owner confirmation that the work was posted is a separate outcome worth tracking.

**The first market has a measurable ceiling.** HK’s Food and Environmental Hygiene Department counted 34,407 licensed food premises in 2024 across a broader set than restaurants and cafés. Multiple premises can share an operator. Reaching 100,000 distinct owners therefore needs additional sectors or markets. Use HK food service to establish the behavior, then measure how well that behavior transfers. [FEHD 2024 annual report, chapter III](https://www.fehd.gov.hk/english/publications/annualrpt/2024/3.html)

## Recruit and run the first 100

| When | Work | What to record |
| --- | --- | --- |
| Week 1 | Choose two HK districts. Invite independent operators who handle their own reviews or promotions. Ask associations or POS partners to distribute an opt-in invitation. Start with 10 observed sessions to find where owners hesitate. | Record invitations, accepted invitations, eligible owners and verification failures by acquisition source. Mark observation or staff help. Record staff minutes per verified owner. |
| Weeks 2–4 | Enroll the first 100 eligible verified owners who onboard independently. Keep a separate assisted group. Start the cohort clock at enrollment, before the first task. Keep owners who never finish in the denominator. | Track time to first approved delivery, the share with usable review evidence, shop/role mismatches and first-task abandonment. Record what owners actually used. |
| Weeks 5–8 | Follow each enrollee for 30 days. For the proposed weekly email experiment, separately invite owners to opt in. Randomize consenting owners once to weekly email or no email. Only send when a real actionable task exists. | Compare both arms by original assignment, including people who never opened a message. Record delivery failures, opt-outs and quiet weeks. Keep staff-assisted outcomes visible. |
| After the last 30-day window closes | Freeze the cohort and review actual examples of repeat work and non-return. | Proposed pass gate is **at least 40 of 100** independently onboarded verified owners delivering a different task at least seven elapsed days after the first, before day 30. |

The pilot operator should enroll consecutive eligible people and use the same recruitment promise in each channel. Explain how the data will be used before enrollment. Capture staff assignment as a verification method and staff coaching as a separate dimension. Someone who needs help after enrollment stays in their assigned cohort. Keep a count of additional assistance and review those sessions before claiming that people returned unaided. Record observed sessions the same day under a pseudonym. Log each hesitation and instance of help, then record the highest level of help for each task. A pattern needs to recur in at least three of ten sessions to become a fix that week. [Observation log](../operations/pilot-observation-log.md)

A result of 40/100 has a roughly 31–50% Wilson 95% interval under simple independent sampling. This is a decision to fund a larger test. It gives little precision for a split of 50 per channel or email arm, and volunteer recruitment limits generalization. If first delivery is low, investigate verification, missing evidence and editing friction. If first delivery is strong and repeat is low, inspect the supply of genuinely new tasks and ask owners what made them return. If assisted owners alone return, repeat the self-serve pilot before buying distribution.

For an observation on the operator’s laptop, [start the local practice workspace and follow the session prompts](../operations/pilot-observation-log.md#local-practice-session). Use these sessions to find usability issues before enrolment.

### Cantonese invitation for the live pilot

Once recruitment is approved, choose the two districts and fill in the reply channel for each distributor. Use the same invitation for direct outreach and partner distribution. The reply channel or recruitment code identifies the source. The [local practice invitation](../operations/pilot-observation-log.md#invite-the-owner) covers a separate session on the facilitator’s laptop.

> 你係咪喺【地區】經營獨立餐廳或咖啡店，平時會親自覆評論或者處理舖頭宣傳？我哋想邀請你用自己部手機試 Kinnso OS。有合適嘅 Google 評論時，你可以揀一則未覆嘅評論，睇吓草稿，改好、確認，再複製去 Google。由你決定幾時貼出。
>
> 登記之後嘅 30 日，我哋想了解你第一次做到邊一步、之後會唔會再用佢做另一件舖頭嘅事，同埋過程中有冇需要幫手。登記前會講清楚會記錄咩、點樣用。如果想了解詳情，可以經【回覆方法】聯絡我哋。想唔想有人喺旁邊觀察，同埋想唔想參加每週任務電郵測試，我哋會分開問你。

Record replies from interested owners privately. A reply opens a conversation. Before enrolment, explain the data use, verify the owner’s role and agree any observation separately. Record a missing usable review even if the owner completes verification. Weekly email has its own opt-in and assignment.

For a partner broadcast, record the distribution date and source code. Enter **distinct owners invited** only when the direct and partner logs support a deduplicated count for that group. A mailing-list size or group membership count can include several people from one shop and people reached directly. If unique invitations cannot be established, leave `invited` unavailable and enter the acceptance and verification figures the logs support. [Weekly acquisition figures](#add-the-acquisition-figures-to-a-weekly-pack)

## What the owner sees

1. An unlocked report with applicable evidence offers **Prepare a review reply**. A verified claim opens the matching task in the right shop. If the original task is gone, the owner lands on that shop’s Today page. An existing scan choice also survives the handoff.
2. Today leads with one action, its provenance and a clear next step. The owner reviews the draft and the business facts behind it. A quiet week leaves room to add confirmed offer details.
3. Approval binds to an exact version. First export or copy uses one delivery. Editing an approved version creates a new draft. Copying is distinct from posting, and the later owner answer is distinct from independent verification.
4. Lite includes three deliveries per workspace per calendar month and excludes rescans. Growth is HK$888 or NT$2,800 per month. Track owners who run out of Lite allowance before they can repeat. The pilot should measure that friction at the real price and allowance.
5. **A shop photo can be improved in Fimmick**, with the owner signed in to their own account. After generating, they upload the image to the shop’s asset library, confirm its usage rights, then write the caption against that approved photo. If a private photo preview expires, Assets tries once to renew it and offers a reload button if the preview still cannot load. Kinnso neither spends the Fimmick credits nor records the generation, so measure how many owners complete the round trip unaided. The photo remains optional: the caption task still offers text only. The poster tool is withheld until its generate form works. Setup and limits are in [the shop photo guide](pocket-agents-n8n.md).

## What makes each distribution stage affordable

| Active owners sought | Acquisition test | Decision before spending more |
| --- | --- | --- |
| 100 | Founder-led recruitment with two districts. Observe owners using their own phones. | Pass the independent repeat gate above. Investigate the number who could verify and had useful evidence, including those lost before enrollment. |
| 1,000 | Compare direct acquisition with one opt-in channel, such as a district trade group or POS provider. Give each source a distinct recruitment code. | Compare mature repeat owners per 100 invitations, acquisition cost per returning owner, and staff minutes per return. Require a second independent partner to reproduce the economics before projecting across its entire network. |
| 10,000 | Repeat the best channel in new districts. Test one adjacent vertical or one Taiwan cohort at a time with its own baseline, language, channels and pricing. | Check reachable unique businesses after overlap, verified owners per reached business, 30/60/90-day retention, paid conversion and contribution margin. Keep markets in local currencies until finance selects an exchange-rate convention. |
| 100,000 | Add distribution only where the measured volume and retained conversion support the target. Use local-date scheduling, deduplicated tasks and bounded work queues as demand grows. | Validate peak traffic, approval and delivery retries, provider budgets, manual verification capacity and recovery using measured workload mixes. Fund channels only when the acquisition plan can replace churn and add the desired net growth. |

**The monthly arithmetic.** At 100,000 active owners, 90% monthly retention requires 10,000 new or reactivated owners per month just to stay level. At 95%, it requires 5,000. For net growth of 2,000 in a month these become 12,000 and 7,000. Count reactivations separately from new owners.

**Channel economics.** As an illustration, if 20% of opt-in prospects verify, 60% of verified owners deliver a first task and 40% of those remain active the next month, a channel yields 4.8 returning owners per 100 prospects. A target of 5,000 such owners would take about 104,200 prospects at those rates. This is a sensitivity calculation. Replace each rate with a measured cohort rate and check whether a partner can reach that many unique prospects. Deduplicate owners across partners and direct sign-ups.

For each channel, divide acquisition spend, partner fees and loaded onboarding labour by its distinct retained owners. For paid acquisition, compare cost per new paying workspace with monthly gross contribution per paying workspace. Subtract payment fees, model and scan charges, support and partner revenue share. A plan price alone cannot establish payback. At every stage record minutes of staff work per verified owner. Even 10 minutes per owner at 10,000 new owners per month consumes about 1,667 staff hours.

## Weekly task email (Phase 21)

The weekly task email is built and stays closed until an operator opens it. A member turns it on in **Settings → Notifications → My emails → One task for the week**; there is no workspace-level switch, because the email is about that person's own next task.

- **Monday enqueue window.** With `WEEKLY_TASK_MAIL_ENABLED=1`, the existing cron dispatch can record owner-week decisions during the Monday 09:00 hour in `Asia/Hong_Kong`. Closed application mail records eligible candidates as `mail_unapproved`. The shared sender can deliver queued reminders on later ticks.
- **One email per owner per week**, even when they operate several shops: the outbox row carries the ISO week label and a partial unique index enforces it, so a duplicate tick inserts nothing.
- **Only when there is real work.** No open action in the owner's shops means no row at all; an empty week never produces an email. A `recommended` action is preferred over one still missing facts. Each row expires at the week's end, so a late send cannot invite work in a past week.
- **The pilot arm is recorded, not inferred.** `owner_pilot_enrollments.email_arm` is set once (`weekly_email`, `control`, `not_run`) and frozen on re-import. A control-arm owner who opted in is held with `experiment_control` and never sent, which is stated plainly in the settings copy.
- **What the report measures.** `report:pilot` shows mail counts by original arm alongside the owner delivery outcomes. The mail section uses each owner’s original assignment as of the cutoff. For assigned owners, the arm totals count sent, held, dead and expired rows from their recorded assignment time. It shows earlier outcomes and outcomes with unknown assignment timing on separate lines. The `not_run` totals start at enrolment. Hold reasons for the main totals distinguish deliberate control holds from send configuration, opt-outs and other reasons. The opt-in count shows owners with a current switch in an accepted, non-demo, non-internal workspace with a usable shop URL. The matching-task count uses the current task state, location scope and counted-delivery evidence. It measures task availability before the sender applies the arm, allowlist, mail approval and weekly deduplication. The photo rows count owners independently in real shops in the enrolment market. An image uploaded before enrolment can contribute to the rights count when its approval was recorded from enrolment through the cutoff. A later rejection leaves an earlier audited approval in the report. For older assets, a dated approval on the asset can supply that evidence while it remains recorded there. Saved drafts count when the run references an image in the same workspace and the image is shared or belongs to the task’s location. The final photo row counts owners who later make a qualifying delivery within their first 30 days. That delivery can be on another task. Kinnso has no data on Fimmick generations, message opens or clicks.
- **Enabling it.** For an authorised staff test, set the staff recipient allowlist, application mail approval `2026-11-mail-v3`, and the provider variables. Enable the weekly pass before the chosen Monday enqueue window and verify the staff inbox and outbox. Follow the [weekly task email runbook](../operations/weekly-task-email.md).

## Enroll owners and read the decision report

Use an operator-controlled environment with the intended `DATABASE_URL`. Set `VALUE_REPORT_HOST` and `VALUE_REPORT_DATABASE` independently to the expected database host and name. Both commands compare the URL with that target before connecting and confirm the database name inside the transaction. The enrolment preview and apply output show the checked host and database alongside the cohort and row counts. The migration must be present before the cohort opens so deliveries can capture the acting user’s role at the time of the event.

Prepare a private UTF-8 CSV with this header and one enrolment per line. Quote fields that contain commas and double any quote inside a quoted field. Malformed quoting returns `csv_quote` with the physical line number. Keep names and contact addresses out of the file. Use the app’s existing user ID and one stable, pseudonymous owner code across that person’s shops.

```csv
owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order
```

Add an optional `email_arm` column (`weekly_email`, `control` or `not_run`) once owners have consented to the weekly-email comparison. A blank or omitted arm starts a new enrolment at `not_run` and preserves the arm on an existing enrolment. An eligible owner can receive an assignment after enrolment. Migration `0030` lets the importer record when the assignment takes effect, at the import time or the enrolment time if it is later. A re-import preserves that time. Older assignments keep an unknown timestamp. Once assigned, an explicit switch or reset returns `email_arm_frozen`.

Record `direct` or `partner` acquisition independently of `none` or `operator` onboarding help. Record an offset-bearing enrollment timestamp before the first delivery. The operator checks the original Google ownership verification or staff assignment before recording `oauth_verified` or `staff_assigned`. The import also requires an accepted owner membership for that market. For baseline participants use `not_run` for experiment order. A contact-channel preference gives no permission to send weekly messages. Preserve the original assignment on later imports. To record withdrawal, add the `status` column with `withdrawn` and retain the original enrolment fields. A blank or omitted status keeps the stored status on re-import and starts a new enrolment as `active`. An explicit `active` for a withdrawn enrolment returns `withdrawal_is_final`. A withdrawn email assignment holds weekly reminders while the owner has no active assignment. The owner’s notification preferences and earlier evidence remain recorded.

```sh
corepack pnpm report:pilot-enroll --cohort hk-food-01 --file owners.csv --preview
corepack pnpm report:pilot-enroll --cohort hk-food-01 --file owners.csv --apply
corepack pnpm report:pilot --cohort hk-food-01 --week 2026-W47
corepack pnpm report:pilot --cohort hk-food-01 --week 2026-W47 --as-of 2026-11-22T10:00:00+08:00 --json
corepack pnpm report:pilot --cohort hk-food-01 --week 2026-W47 --pack ./pilot-packs
```

Use an ISO timestamp with seconds and an explicit offset for `enrolled_at` and `--as-of`. Use `Z` for UTC or an offset such as `+08:00` for Hong Kong. Enrolment timestamps accept up to three fractional digits. Report cutoffs accept up to six, and the pack records the exact cutoff in UTC. A future `--as-of` returns `future_cutoff` before the report runs or a pack is written. For the current week, omit `--as-of` to take a snapshot at the current time. A completed week includes records through the last microsecond before Monday 00:00 HKT. **Activity during the named week** shows new enrolments, first qualifying deliveries, first qualifying repeats, and eligible HK owners reaching day 30 during that week. The counts stop at the report cutoff if it falls within the week. The G2 gate and cohort totals accumulate through the cutoff.

The first command validates the file in a read-only snapshot. Its JSON shows each owner code, the physical CSV line in `sourceLine`, the previous and proposed enrolment status and email arm, and whether the row would be created, updated or unchanged. For an update, `changedFields` lists the enrolment fields that would change. Created and unchanged rows show an empty list. Use the line number to review contact-channel and import-batch changes in the private CSV. If you supplied `--batch`, review that value as well and use the same option when applying. The preview leaves batch label values out of its output. The `withdrawals` count covers active-to-withdrawn changes. An unchanged withdrawn enrolment contributes zero. `newEmailAssignments` counts first assignments to `weekly_email` and `control`, both on new enrolments and on existing `not_run` rows. Re-importing an established assignment contributes zero. The `gateCriteria` field shows `meets_criteria` for independently onboarded, ownership-verified HK owners, `non_hk` for other markets, or `assisted_or_unverified` for HK owners with assisted or unknown onboarding or without verified ownership. The weekly report determines maturity and selection for the first 100. The preview shows the target host and database and omits app user IDs and database credentials. Read the preview before applying the same CSV in a separate command. The apply command validates again and writes in a single transaction. A rejected CSV row reports the physical line and the reason, for example `row 4: owner_not_verified`. Open that line in the private CSV to correct it. A failed batch leaves enrolments unchanged. Once 100 eligible HK owners have matured, a new eligible owner dated at or before the 100th owner’s enrolment is rejected with `gate_denominator_frozen`. The check uses the database clock and the existing cohort when the import checks it. The batch that fills the gate can arrive in any CSV row order. Later eligible enrolments and earlier roll-up-only enrolments can still be imported. A withdrawal keeps its original place in the gate. The text report gives aggregate counts. The JSON report adds one row per pseudonymous owner for investigating outcomes. Enrolment, first owner draft attempt, first qualifying delivery and qualifying repeat timestamps preserve up to six fractional digits in UTC. `--pack <directory>` writes the aggregate report even when stdout uses JSON. It writes the gate wording, target database and host, reproduction command and the read-only owner, weekly mail and aggregate G2 SQL statements with their bind values. The exact week-close cutoff uses `pilot-<cohort>-<week>.md`. Earlier and later cutoffs use a separate `-as-of-<UTC timestamp>` suffix, with hyphens in place of time colons. The pack and text report label the cutoff status. The connection string stays in the operator’s environment. The pack records the counts at generation time. A later query can see changed mail preferences or records. Write packs to a local directory on a filesystem that supports hard links, such as NTFS. The command publishes the file after writing the full report. If that filename exists, the command reports `exists`. Use `--force` only if a pack was written under the wrong filename and has yet to be used as evidence. A failed correction preserves the existing file.

Use an existing writable `--pack` directory on a filesystem that supports hard links. If a pack save fails, stdout still contains the report. The terminal prints the failure code and recovery guidance on stderr. For an existing pack, open it or choose another directory for the new copy. When retrying a save, reuse the week and `--as-of` cutoff shown in the report.

The saved pack preserves the figures from its original read. To replay it, set `DATABASE_URL` in your shell for the recorded database and run the Bash or PowerShell block under **Rerun at the same cutoff**. Each block uses the saved cohort, week, cutoff and database port. When the URL omits its port, `report:pilot` uses `PGPORT` if set and otherwise uses 5432. A replay rejects a different port before connecting. A rerun at the same cutoff applies that cutoff to dated activity and reads current enrolment status, opt-ins and matching tasks. A later withdrawal can change the active and withdrawn counts, while the owner keeps their place in the gate. Keep the original pack when comparing it with a rerun. To check the gate directly in PostgreSQL, run **Verify the G2 decision** with the saved cohort and cutoff. It returns the selected denominator, qualifying repeat count, rate, decision, total enrolments and the four main gate exclusions in one row. The row also includes the four counts under **Activity during the named week**. The activity field is unavailable when the saved cutoff precedes the week.

The expansion decision stays pending until 100 eligible owners have completed their observation windows. Day 30 starts 720 elapsed hours after enrolment, and a delivery at that instant is outside the owner’s window. The decision pack says when the cutoff includes no enrolments or when no enrolment meets the criteria. While the decision is pending, the pack shows eligible HK enrolments, how many have reached day 30 and how many additional eligible enrolments the cohort needs. Once at least 100 eligible owners have enrolled, the enrolment shortfall is zero. While the denominator is still filling, **Projected full denominator** shows when the 100th eligible enrolment known at the cutoff reaches day 30. The projection uses the enrolment evidence available in that report and can change if a later read includes new or corrected enrolments. A rate is unavailable until at least one owner is selected, and the median first-delivery time is unavailable until a selected owner delivers. At 100 selected owners, it shows whether at least 40 returned and delivered a second qualifying task. A preliminary 20/50 stays pending. Store the dated decision report so it can be reviewed alongside acquisition spend, operator hours and any assistance after enrollment.

## Pilot reporting

Use the read-only weekly value report for its existing location and operations measures. Use the pilot cohort output for the owner-level expansion decision. Compare channel and onboarding help separately. Produce aggregate results and preserve explicit unknowns for historical actions with no role evidence. Roll up workspace billing separately from owner activity. Read the cohort totals through the as-of cutoff. The Hong Kong week identifies the pack and supplies its default cutoff. The delivery roll-up includes owners who reached day 30. The enrolment section shows how many owners still under 30 days have a first qualifying delivery or repeat through the cutoff. Both counts use all owners still in their windows, including withdrawn owners and owners outside the G2 criteria. The photo funnel includes all enrolled owners through the cutoff.

The gate lists each excluded enrolment once. Its counts apply market first, then onboarding and verified ownership, then maturity, then the first-100 cap. Add the exclusions to the selected denominator to reconcile with total enrolment. The gate also shows how many selected owners made a first qualifying delivery and the median elapsed hours from enrolment to that delivery among those who made one. The gate also shows owners who attempted an in-app task draft without a qualifying delivery and owners with neither event on record. The three counts add up to the selected denominator. An attempt comes from the recorded owner role at the time of generation and includes failed runs. The database captures attempts and approved deliveries for the enrolment market. A later approval of another version preserves the earlier counted delivery. A superseded version with a dated approval and a counted delivery can still appear as unknown history if its role evidence is missing. Use observation notes to interpret missing events and find where owners stopped.

**Gate delivery by email arm** breaks down the same selected G2 owners by their original arm at the report cutoff. Each row shows its selected denominator, first and second qualifying delivery counts, and how many owners have missing history. The accompanying counts show how many attempted a draft without qualifying delivery and how many had neither event recorded. Withdrawals and non-activators stay in their original groups. The observation window starts at enrolment, so an attempt or delivery can predate assignment. Read the split as a description of owner outcomes alongside the separate mail counts.

**Gate delivery by acquisition source** shows the selected owners, first deliveries, qualifying repeats and missing delivery history for `direct`, `partner` and `unknown`. The source rows add up to the gate totals. **Dimensions** shows the wider breakdown among owners who reached day 30, including those outside G2.

**Caption paths** compares photo-backed and text-only drafts. The pack shows owners who reached day 30 and adds a second section when other owners are still in their observation windows. The second section counts activity through the report cutoff. When an owner reaches day 30, their completed window appears in the first section. Each row counts owners who saved a generated draft, delivered that exact version, or delivered an approved manual edit linked to it in version history. One owner can appear in both paths and both delivery counts. Manual edits with missing version history still appear in general delivery totals when they qualify. Use the observation notes to understand why owners chose either path.

## Acquisition review for the decision meeting

Keep a dated acquisition and staff-time summary alongside the decision pack. Record the cohort, report cutoff in UTC, market, currency, and source of each total. Match each cost total to the people and period covered by the outcome it will be compared with. Include recruitment and verification effort for owners who dropped out before enrolment. Track pilot observation time separately from the staff time a regular enrolment would require.

| Recruitment source | Distinct owners invited | Accepted | Verified | Verification failures | Spend and partner fees | Recruitment and verification minutes | Onboarding and follow-up minutes | Selected G2 owners | G2 qualifying repeats |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Direct | | | | | | | | | |
| Partner | | | | | | | | | |
| Unknown | | | | | | | | | |

Use the recruitment log for invitation and verification figures and the dated finance and staff logs for costs and time. Deduplicate people across sources and use the recorded source for each enrolment. Copy the last two counts from **Gate delivery by acquisition source**. For a channel that also served other cohorts or markets, use an explicit allocation backed by the logs or leave the cost comparison unavailable. Mark missing figures and ratios with a zero denominator as unavailable.

For staff minutes per verified owner, divide the two staff-minute columns combined by verified owners for the same recruitment group. Once G2 has a decision, use the number of selected owners with a qualifying repeat as the denominator for two measures. Divide the matched recruitment and onboarding minutes by that count for staff minutes per return. Divide matched spend, fees and labour cost by the same count for HK dollars per return. Staff minutes can be reported when the hourly rate is unknown. Record the hourly labour rate and any allocation used. Keep that pilot repeat measure distinct from monthly retention or paid-workspace payback. Record the decision, evidence and any follow-up alongside the original pack.

### Add the acquisition figures to a weekly pack

Pass `--acquisition <file>` to `report:pilot` to combine the aggregate recruitment log with the report’s source counts. The option works with text, `--json` and `--pack`. Use the same cohort and exact cutoff for both inputs. A week-close cutoff includes the final microsecond of the week. For example, with the report database target already configured, run this command against a private aggregate file and an existing private pack directory.

```sh
corepack pnpm report:pilot --cohort hk-food --week 2026-W09 --as-of 2026-03-01T15:59:59.999999Z --acquisition "private/acquisition.json" --pack "private/packs"
```

This fictional input shows the required shape. Deduplicate people across all sources before entering counts. Use `unknown` for an unrecorded recruitment source. Omit a channel or use `null` for a missing figure. Enter `0` only when the log confirms zero. `sourceRef` is a short private log or allocation code using letters, digits, periods, underscores or hyphens. Keep names, contacts and individual records in the source log.

```json
{
  "cohort": "hk-food",
  "asOf": "2026-03-01T15:59:59.999999Z",
  "market": "hk",
  "currency": "HKD",
  "channels": [
    {
      "source": "direct",
      "invited": 125, "accepted": 105, "verified": 100, "verificationFailures": 5,
      "spendHkd": 600, "partnerFeesHkd": 0, "hourlyRateHkd": 120,
      "recruitmentMinutes": 200, "onboardingMinutes": 100, "observationMinutes": 60,
      "costsMatchSelectedGroup": true, "sourceRef": "direct-allocation-02"
    },
    { "source": "partner" },
    { "source": "unknown" }
  ]
}
```

`spendHkd` covers non-labour recruitment spend exclusive of partner fees. `recruitmentMinutes` includes verification work through dropout. `onboardingMinutes` includes follow-up. Keep observation minutes separate from both. Set `costsMatchSelectedGroup` to `true` only when the reference documents that the spend, fees and labour cover recruitment for the selected group at this cutoff, including its share of unsuccessful invitations. If the recruitment group also served owners outside the selected group, retain its total effort for staff minutes per verified owner. Leave `costsMatchSelectedGroup` false or unset. To calculate cost per qualifying repeat, add a `selectedCosts` object containing the allocated `spendHkd`, `partnerFeesHkd`, `hourlyRateHkd`, `recruitmentMinutes`, `onboardingMinutes` and its own `sourceRef`. Keep the allocation unavailable until the logs support it. The report reads first delivery and repeat counts directly from the cohort query.

In this example, 300 staff minutes for 100 verified owners gives 3 minutes per verified owner. If the cohort has matured and 40 selected direct owners qualify, the same 300 minutes gives 7.5 staff minutes per qualifying repeat. HK$600 in spend plus HK$600 in labour gives HK$30 per repeat. The pack records the input digest. Keep the original aggregate file for replay. A second write to the same dated pack requires the existing explicit correction procedure.

## Record the G2 decision

Save a copy of this record with the original decision pack and acquisition summary. Record the meeting time with its time zone and the exact UTC cutoff used by the pack. Keep owner details in the private observation and interview notes and reference those notes by pseudonymous code where needed.

| Evidence | Result |
| --- | --- |
| Cohort, named week, pack filename and exact cutoff | |
| Decision meeting time, participants and decision owner | |
| G2 decision, selected denominator and qualifying repeat count | |
| Total enrolments and four exclusions from the aggregate replay | |
| First delivery, repeat and missing-evidence counts that informed the decision | |
| Observation and interview findings, including any help after enrolment | |
| Acquisition spend, staff time and limits of those figures | |
| Next phase or follow-up, with reason, owner and review date | |

- **Pending.** Record the enrolment shortfall or projected full-denominator date from the pack and choose a later readout. A partial result stays pending even when it already contains 40 qualifying repeats.
- **Met.** Attach the pack to the P25 handoff. Include the unresolved usability, staffing and acquisition questions that the 1,000-owner readiness work must address. The decision is based on the first 100 eligible HK owners who reached day 30.
- **Missed.** Keep the observed cohort size fixed while diagnosing. Use the first-delivery and repeat breakdowns to choose five to eight follow-up interviews. Name one or two fixes and record which observed behaviour or documented check would verify each fix. Keep the original first-100 result at its cutoff. Changes introduced after those owners reached day 30 cannot create new qualifying deliveries in their closed windows. Record any proposed follow-up measurement with its own cohort, dates and approval.

### Missed-gate interviews

Invite owners who consent to a follow-up. Include owners without a recorded first delivery and owners with a recorded first delivery but no qualifying repeat. If available, include owners who completed a qualifying repeat to understand what differed. Use the pack to identify outcomes and the private observation notes to check where each session stopped.

| Topic | Ask about a specific task |
| --- | --- |
| First delivery | What were you trying to finish the first time? What was the last thing you did, and what happened next? |
| Return and timing | When did you next have work like this? What job did you do, and how did you finish it? |
| Assistance | Did you ask anyone for help? What did they do, and what did you do yourself? |
| Usable output | What did you do with the draft or exported text? What did you check or change before using it? |

Record what the owner recalls, what the app or worksheet confirms, and what remains unclear. Use recurring observations to choose fixes and keep the interview evidence qualitative. A reported use outside Kinnso belongs in the notes alongside the recorded delivery evidence.
