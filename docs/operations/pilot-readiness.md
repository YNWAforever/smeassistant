# 錦汶館 pilot — readiness brief

One page for the decision on what to do next. It summarises evidence recorded in this repository; the detail lives behind the links and is never repeated here.

## Where the pilot stands

The owner platform and the weekly task email are built and verified locally. The pilot has **not** launched: there is no hosted deployment, no owner is enrolled, and no application email has ever been sent.

| Area | State |
|---|---|
| Owner flows (Today, Tasks, photo round trip, caption and review delivery) | Built; exercised in local Chromium rehearsals |
| Weekly task email | Built behind a closed flag; checks and runbook ready; never sent |
| Observation tooling for the first session | Complete: worksheet export, record check, set tally, session-time cues |
| Release candidate | Local candidate authorized on 1 December from the reviewed pilot tree based on `5463eda8`. Match the full candidate SHA to its release-check results before deployment. |
| Hosted acceptance, staff mail, enrolment, G2 | Not started |

## Local verification

On 1 December all 728 PostgreSQL integration cases across 68 files passed after five suites were updated for migration `0031`. Docker removed every fixture created by the run. The application rerun passed the identity, practice-launcher and source-hygiene suites that had timed out earlier. The working tree also passed lint, typecheck, migration replay, the guarded production build and the route budgets. The release matrix still needs to pass on the authorized commit.

- The 1 December follow-up passed 7,597 application tests across 618 files, 62 isolated media tests and 525 workspace package tests.
- Disposable PostgreSQL applies all 28 migrations through `0031` and verifies 52 tables and 612 columns with zero pending on replay.
- `pilot:local --check` passes end to end: 14 public probes, both approved text downloads, the weekly preference on and off, the decision pack, the observation files and teardown.
- A driven headed session reaches **錦汶館 → 今日**, prints the Hong Kong handoff and session-window times, and exits cleanly. Every launcher mode has been exercised on the current tree: default, mobile at 375 px, preflight, the automated check, and the three worksheet commands in the order the guide gives them.
- Launching a second session while one runs is refused with the overlap message the guide documents, and the first session keeps working and ends cleanly.
- The guarded production build, credential scan and route budgets pass on the current tree: 112 public artifacts scanned with no secret exposure, and all 45 measured routes within their first-load budget, the largest being 283 of 300 KB.
- A test keeps the documented probe count and migration count equal to the code and the migration folder, so the operator instructions cannot quietly go stale.

The release gates still have to run on the commit that is authorised. This build verifies the working tree, not a deployment.

## What blocks the launch

| Blocker | Evidence needed | Whose action |
|---|---|---|
| The first observed session | The 27 November 2026 worksheet is blank. A fresh 錦汶館 session has been selected and its worksheet prepared. The owner and facilitator still need to agree a time. Check and tally the worksheet after the session | You and one owner |
| A release candidate | An authorised commit SHA with the gate matrix passed on that SHA | Engineering (local commit authorized) |
| G0 hosted acceptance | A chosen origin and database, migrations through `0031`, readiness green, a signed-in owner journey, `launch:check --origin` | Your hosting choice, then engineering |
| G1 staff send | Approved recipient scope, provider credentials, one Monday window, a matching receipt and inbox arrival | Your credentials and approval |
| Enrolment and G2 | The first owners imported, weekly readouts, then weeks of real cohort activity | Recruitment, then time |

## The next five steps

1. Run one local practice session: `pilot:local --observation-template "<file>"`, then `--preflight`, then `pilot:local`. Record elapsed times and help under a practice code.
2. Check and count the record: `pilot:local --worksheet-check "<file>"`, then `pilot:local --worksheet-tally "<folder>"`.
3. Record the authorized release commit and the local gate results for its exact SHA.
4. Choose the hosted target, apply migrations and sign the hosted acceptance matrix.
5. Open application mail for the staff address only, observe one Monday send, then enrol the first owners.

## What has not happened

No staging or hosted deployment, no migration against a shared database, no application email, no enrolment, no paid provider call, and no live Fimmick generation. The practice shop, drafts and photos are local fixtures, and they are not acceptance evidence.

## Where the detail lives

- [Facilitator guide and observation log](pilot-observation-log.md#local-practice-session)
- [Weekly task email runbook](weekly-task-email.md) and the [G1 staff send record](weekly-task-email.md#record-the-staff-send-g1)
- [Launch evidence and handoff](../implementation/owner-platform-v1/PHASE-22-LAUNCH.md#current-handoff)
- [Roadmap, gates and phases](../implementation/owner-platform-v1/ROADMAP-NEXT.md)
- [Owner pilot guide, enrolment and decision pack](../ux/owner-weekly-pilot.md#enroll-owners-and-read-the-decision-report)
