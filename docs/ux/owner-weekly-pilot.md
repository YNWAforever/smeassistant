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

The pilot operator should enroll consecutive eligible people and use the same recruitment promise in each channel. Explain how the data will be used before enrollment. Capture staff assignment as a verification method and staff coaching as a separate dimension. Someone who needs help after enrollment stays in their assigned cohort. Keep a count of additional assistance and review those sessions before claiming that people returned unaided. Record observed sessions the same day in **[the observation log](../operations/pilot-observation-log.md)**: pseudonymous, one row per hesitation, and only a pattern seen in at least three of ten sessions becomes a fix that week.

A result of 40/100 has a roughly 31–50% Wilson 95% interval under simple independent sampling. This is a decision to fund a larger test. It gives little precision for a split of 50 per channel or email arm, and volunteer recruitment limits generalization. If first delivery is low, investigate verification, missing evidence and editing friction. If first delivery is strong and repeat is low, inspect the supply of genuinely new tasks and ask owners what made them return. If assisted owners alone return, repeat the self-serve pilot before buying distribution.

## What the owner sees

1. An unlocked report with applicable evidence offers **Prepare a review reply**. A verified claim opens the matching task in the right shop. If the original task is gone, the owner lands on that shop’s Today page. An existing scan choice also survives the handoff.
2. Today leads with one action, its provenance and a clear next step. The owner reviews the draft and the business facts behind it. A quiet week leaves room to add confirmed offer details.
3. Approval binds to an exact version. First export or copy uses one delivery. Editing an approved version creates a new draft. Copying is distinct from posting, and the later owner answer is distinct from independent verification.
4. Lite includes three deliveries per workspace per calendar month and excludes rescans. Growth is HK$888 or NT$2,800 per month. Track owners who run out of Lite allowance before they can repeat. The pilot should measure that friction at the real price and allowance.
5. **A shop photo can be improved in Fimmick**, with the owner signed in to their own account. After generating, they upload the image to the shop’s asset library, confirm its usage rights, then write the caption against that approved photo. Kinnso neither spends the Fimmick credits nor records the generation, so measure how many owners complete the round trip unaided. The photo remains optional: the caption task still offers text only. The poster tool is withheld until its generate form works. Setup and limits are in [the shop photo guide](pocket-agents-n8n.md).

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

- **One pass a week.** The existing cron dispatch runs the pass only during the Monday 09:00 hour in `Asia/Hong_Kong`, and only when `WEEKLY_TASK_MAIL_ENABLED=1` **and** mail is open. There is no second scheduler.
- **One email per owner per week**, even when they operate several shops: the outbox row carries the ISO week label and a partial unique index enforces it, so a duplicate tick inserts nothing.
- **Only when there is real work.** No open action in the owner's shops means no row at all; an empty week never produces an email. A `recommended` action is preferred over one still missing facts. Each row expires at the week's end, so a late send cannot invite work in a past week.
- **The pilot arm is recorded, not inferred.** `owner_pilot_enrollments.email_arm` is set once (`weekly_email`, `control`, `not_run`) and frozen on re-import. A control-arm owner who opted in is held with `experiment_control` and never sent, which is stated plainly in the settings copy.
- **What the report measures.** Arm comparison and the photo round trip are in `report:pilot`. Opens and clicks are not measured, and message sends stay out of the decision report; the decision variable remains work delivered.
- **Enabling it.** Set the new approval version `2026-11-mail-v3`, the provider variables, and a test-recipient allowlist before any real cohort, run one staged send to staff addresses, then set `WEEKLY_TASK_MAIL_ENABLED=1`. The staged sequence, verification queries and rollback are in the [weekly task email runbook](../operations/weekly-task-email.md).

## Enroll owners and read the decision report

Use an operator-controlled environment with the intended `DATABASE_URL`. Set `VALUE_REPORT_HOST` and `VALUE_REPORT_DATABASE` independently to the expected database host and name. Both commands check the target before opening a connection. The migration must be present before the cohort opens so deliveries can capture the acting user’s role at the time of the event.

Prepare a private UTF-8 CSV with this header. Keep names and contact addresses out of the file. Use the app’s existing user ID and one stable, pseudonymous owner code across that person’s shops.

```csv
owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order
```

Add an optional `email_arm` column (`weekly_email`, `control` or `not_run`) once owners have consented to the weekly-email comparison. A file without it imports everyone as `not_run`. An arm may be assigned after enrolment, but once recorded it is frozen: re-import cannot move an owner between arms or clear one back to `not_run`.

Record `direct` or `partner` acquisition independently of `none` or `operator` onboarding help. Record an offset-bearing enrollment timestamp before the first delivery. The operator checks the original Google ownership verification or staff assignment before recording `oauth_verified` or `staff_assigned`. The import also requires an accepted owner membership for that market. For baseline participants use `not_run` for experiment order. A contact-channel preference gives no permission to send weekly messages. Preserve the original assignment on later imports. To record withdrawal, add the `status` column with `withdrawn` and retain the original enrollment fields.

```sh
corepack pnpm report:pilot-enroll --cohort hk-food-01 --file owners.csv
corepack pnpm report:pilot-enroll --cohort hk-food-01 --file owners.csv --apply
corepack pnpm report:pilot --cohort hk-food-01 --week 2026-W47
corepack pnpm report:pilot --cohort hk-food-01 --week 2026-W47 --as-of 2026-11-22T10:00:00+08:00 --json
corepack pnpm report:pilot --cohort hk-food-01 --week 2026-W47 --pack ./pilot-packs
```

The first command validates the file without writing. The second applies it in one transaction. The text report gives aggregate counts. The JSON report adds one row per pseudonymous owner for investigating outcomes. `--pack <directory>` writes the same report as a dated, self-contained file (`pilot-<cohort>-<week>.md`) that carries the gate wording, the target database and host, and the exact command to reproduce it; the connection string is never written. The pack refuses to overwrite an existing week, because a decision artifact that changes afterwards is not evidence — pass `--force` only to correct a wrong filename. The expansion decision stays pending until 100 eligible owners have completed their observation windows. At that point it shows whether at least 40 returned and delivered a second qualifying task. A preliminary 20/50 stays pending. Store the dated decision report so it can be reviewed alongside acquisition spend, operator hours and any assistance after enrollment.

## Pilot reporting

Use the read-only weekly value report for its existing location and operations measures. Use the pilot cohort output for the owner-level expansion decision. Compare channel and onboarding help separately. Produce aggregate results and preserve explicit unknowns for historical actions with no role evidence. Roll up workspace billing separately from owner activity. Report the last complete observation date and the number of owners still waiting for a full 30-day observation window.
