# 錦汶館 pilot — readiness brief

One page for the decision on what to do next. It summarises evidence recorded in this repository; the detail lives behind the links and is never repeated here.

## Pilot handoff, 10 December 2026

G0 passed on HK staging. The owner approved one saved version and copied it. The first copy used one delivery and both retries left usage at one. The owner also confirmed the approved version’s edit control is visible. 錦汶館 now has a bound owner, an open review-request task with one saved draft, and a `zh-HK` weekly opt-in. Staging release `5c865c91` passed the single-recipient mail preflight. The dispatch probe recorded zero sends. G1 awaits inbox evidence.

### Monday staff send

- **14 December at 08:45 HKT.** The operator checks the staging target, live release, the single authorised recipient, the opted-in owner, the open task and the baseline outbox. Leave the existing task available until the window. Check `mail:check-scope` against the private approved list in `drain-only` mode, then check the intended `weekly-window` configuration at `2026-12-14T09:01:00+08:00` before enabling the weekly flag on staging. Allow time for the configuration to go live.
- **09:00–10:00 HKT, week `2026-W51`.** Target dispatch at 09:01 and recheck at 09:06. The first tick can enqueue and send. Follow the same owner-week row across ticks. When the test finishes, clear the weekly flag, verify the release is back in `drain-only` mode and reconcile the [staff receipt](weekly-task-email.md#record-the-staff-send-g1). If the window closes before enqueue, record a missed window and clear the flag.
- **Owner verification.** Record inbox arrival, Cantonese copy, the link opening the saved review-request task, and the weekly preference showing off after unsubscribe. Keep the evidence private. G1 passes when those checks and the provider receipt agree.

### First independent owners

After recruitment approval, choose two HK districts and use the [Cantonese invitation](../ux/owner-weekly-pilot.md#cantonese-invitation-for-the-live-pilot). Once the mobile draft change is deployed, observe ten owners on their own phones. Ask each to write a review invitation in their own words and find it again. The facilitator’s reference path is **待辦 → 新增 → 其他寫法 → 邀請近期顧客留下 Google 評論 → 自己寫草稿**. The owner can save a version and reopen it from the task list. The account menu leads to **設定**, notifications and the personal weekly switch. Let the owner decide whether to opt in. Record help and hesitation on the [observation worksheet](pilot-observation-log.md#session-header).

Use the [enrolment and reporting guide](../ux/owner-weekly-pilot.md#enroll-owners-and-read-the-decision-report) for the first 100 independently onboarded, verified HK owners. Exclude staff practice and the self-operated 錦汶館 from enrolment. Keep owners with zero deliveries in the denominator. The report’s draft-attempt metric reads generation runs, so a manual save alone can appear in the group with neither a run nor a delivery. Record manual saves on the worksheet. Expansion requires at least 40 owners to deliver a different task at least seven elapsed days after their first delivery and before their 30-day window closes.

## Local verification

The 1 December candidate passed 728 PostgreSQL integration cases across 68 files. Its local verification record and per-command logs are under `work/release-checks/d077936aee5cdacaf0e0418205a2061c9f1a3d2d` in the pilot checkout. The adjacent Markdown record identifies the candidate and the sources used for each browser run.

- The 1 December follow-up passed 7,597 application tests across 618 files, 62 isolated media tests and 525 workspace package tests.
- Disposable PostgreSQL applies all 28 migrations through `0031` and verifies 52 tables and 612 columns with zero pending on replay.
- `pilot:local --check` passes end to end: 14 public probes, both approved text downloads, the weekly preference on and off, the decision pack, the observation files and teardown.
- A driven headed session reaches **錦汶館 → 今日**, prints the Hong Kong handoff and session-window times, and exits cleanly. Every launcher mode has been exercised on the current tree: default, mobile at 375 px, preflight, the automated check, and the three worksheet commands in the order the guide gives them.
- Launching a second session while one runs is refused with the overlap message the guide documents, and the first session keeps working and ends cleanly.
- The guarded production build and credential scan on `d077936a` covered 112 public artifacts. All 45 measured routes met their first-load budget. The largest used 283 of 300 KB.
- A test keeps the documented probe count and migration count equal to the code and the migration folder, so the operator instructions cannot quietly go stale.

The candidate passed 129 default merchant acceptance cases. All 21 cases intentionally skipped in that configuration passed in the enabled configuration. The matching public and offline suites passed 40 and 52 cases respectively. The [launch record](../implementation/owner-platform-v1/PHASE-22-LAUNCH.md#current-handoff) identifies the candidate used for these results.

On 2 December, the reporting change committed as `295597d9` passed 18 acquisition checks and 19 pilot database integration cases. The application suite passed 7,615 tests, the isolated media suite passed 62 and the workspace packages passed 525. Typechecking, the guarded production build, route budgets and repository boundary checks passed. Lint reported zero errors and 13 warnings. The disposable fixture recorded 300 recruitment and onboarding minutes, 60 observation minutes, 100 verified owners and 40 qualifying repeats. The JSON report and dated pack agreed on 7.5 staff minutes per qualifying repeat, 3 minutes per verified owner and HK$30 per qualifying repeat. [Acquisition measures and input format](../ux/owner-weekly-pilot.md#add-the-acquisition-figures-to-a-weekly-pack)

On pilot commit `b6bdcda6`, all 28 migrations applied through `0031` and replay found zero pending. Of the 728 database integration cases, 720 passed in the full run. Docker timed out while starting the fixture for the other eight. All eight passed in isolation. The Chromium shop rehearsal on that commit exported both approved texts, verified its decision pack and cleared its files. The earlier browser reports cover the same application and browser test sources. Each of the 21 default merchant skips matched an enabled pass by test ID.

The Docker timeout left a temporary database running after creation. The follow-up fixture fix labels each launch, verifies the container ID and labels before removal, and removes its anonymous data volume. With the revised fixture, all 728 database tests passed in one run across 68 files. A live Docker check confirmed removal of its exact container and data volume. The full suite restored the labelled container inventory. The follow-up also passed 7,619 application tests, 62 media tests, 525 package tests, the guarded build across 112 public artifacts, and all 45 route budgets. Lint reported zero errors and 13 warnings. Two anonymous volumes created during that window had no fixture ownership label or retained Docker event identifying their creator, so the machine-wide volume comparison remains inconclusive.

## Where the detail lives

- [Facilitator guide and observation log](pilot-observation-log.md#local-practice-session)
- [Weekly task email runbook](weekly-task-email.md) and the [G1 staff send record](weekly-task-email.md#record-the-staff-send-g1)
- [Launch evidence and handoff](../implementation/owner-platform-v1/PHASE-22-LAUNCH.md#current-handoff)
- [Roadmap, gates and phases](../implementation/owner-platform-v1/ROADMAP-NEXT.md)
- [Owner pilot guide, enrolment and decision pack](../ux/owner-weekly-pilot.md#enroll-owners-and-read-the-decision-report)
