# 錦汶館 pilot — readiness brief

One page for the decision on what to do next. It summarises evidence recorded in this repository; the detail lives behind the links and is never repeated here.

## Where the pilot stands

The owner platform and the weekly task email are built and verified locally. The pilot has **not** launched: there is no hosted deployment, no owner is enrolled, and no application email has ever been sent.

| Area | State |
|---|---|
| Owner flows (Today, Tasks, photo round trip, caption and review delivery) | Built; exercised in local Chromium rehearsals |
| Weekly task email | Built behind a closed flag; checks and runbook ready; never sent |
| Observation tooling for the first session | Complete: worksheet export, record check, set tally, session-time cues |
| Release candidate | `d077936a` passed the 1 December release matrix. The 2 December reporting candidate `b6bdcda6` has the additional database and shop rehearsal results below. The release engineer selects the SHA for hosted acceptance. |
| Hosted acceptance, staff mail, enrolment, G2 | Not started |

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

## What blocks the launch

| Blocker | Evidence needed | Whose action |
|---|---|---|
| The first observed session | The 27 November 2026 worksheet is blank. A fresh 錦汶館 session has been selected and its worksheet prepared. The owner and facilitator still need to agree a time. Check and tally the worksheet after the session | You and one owner |
| G0 hosted acceptance | A chosen staging origin, Neon database and Auth target, migrations through `0031`, readiness green, a signed-in owner journey, `launch:check --origin` | Your hosting choice, then engineering |
| G1 staff send | Approved recipient scope, provider credentials, one Monday window, a matching receipt and inbox arrival | Your credentials and approval |
| Enrolment and G2 | The first owners imported, weekly readouts, then weeks of real cohort activity | Recruitment, then time |

## The next five steps

1. Run one local practice session: `pilot:local --observation-template "<file>"`, then `--preflight`, then `pilot:local`. Record elapsed times and help under a practice code.
2. Check and count the record: `pilot:local --worksheet-check "<file>"`, then `pilot:local --worksheet-tally "<folder>"`.
3. Choose the hosted target and confirm the selected release SHA against its verification record. Once authorised, apply migrations and sign the hosted acceptance matrix.
4. Open application mail for the approved staff address and observe one Monday send.
5. Enrol the first owners after recruitment approval. Include the dated [acquisition figures](../ux/owner-weekly-pilot.md#add-the-acquisition-figures-to-a-weekly-pack) with their first cohort readout.

## What has not happened

No staging or hosted deployment, no migration against a shared database, no application email, no enrolment, no paid provider call, and no live Fimmick generation. The practice shop, drafts and photos are local fixtures, and they are not acceptance evidence.

## Where the detail lives

- [Facilitator guide and observation log](pilot-observation-log.md#local-practice-session)
- [Weekly task email runbook](weekly-task-email.md) and the [G1 staff send record](weekly-task-email.md#record-the-staff-send-g1)
- [Launch evidence and handoff](../implementation/owner-platform-v1/PHASE-22-LAUNCH.md#current-handoff)
- [Roadmap, gates and phases](../implementation/owner-platform-v1/ROADMAP-NEXT.md)
- [Owner pilot guide, enrolment and decision pack](../ux/owner-weekly-pilot.md#enroll-owners-and-read-the-decision-report)
