# Kinnso OS development plan from the first ten shops to 100,000 active owners

The immediate decision is whether independent Hong Kong café and restaurant owners return to deliver a second useful task. The first ten observations guide the next product change. The first 100 eligible owners determine whether to fund a larger channel test. Estimates below start when their named inputs are available.

---

## 1. Where we actually are

The next milestone is one observed local practice session with a consenting shop owner. Start with `corepack pnpm pilot:local --preflight`, then use `corepack pnpm pilot:local` for the handoff. Use `--mobile` to show the phone-width layout on the operator’s laptop. Record the practice under a pseudonym outside the live cohort. Hosted deployment and staff mail are deferred until separately authorized. [Facilitator guide](../../operations/pilot-observation-log.md#local-practice-session) · [Launch evidence and handoff](PHASE-22-LAUNCH.md#current-handoff) · [Pilot readiness brief](../../operations/pilot-readiness.md)

| Fact | Evidence |
|---|---|
| Phase 21 is built and locally verified: weekly owner task email behind a closed flag, pilot email arm, photo round-trip and per-arm mail facts in the pilot report | `PHASE-21-REPORT.md` |
| The AIGC pilot path is one verified tool — the Fimmick photo editor — opened in the owner's language, with a manual return to the shop's assets | `docs/ux/pocket-agents-n8n.md` |
| A local browser rehearsal using a 錦汶館 fixture verifies that the zh-HK weekly preference persists and the closed weekly pass creates zero mail rows | `e2e/acceptance/pilot-shop-weekly-email.spec.ts` |
| The pilot has **not** launched: no hosted deployment, no owner enrolled, no mail ever sent | Phase 21 report; `launch:check` requires `--origin` |
| Blocked on other people: Fimmick API execution (no credential or run contract), poster designer (its form never renders), Instagram publishing (no Meta app; `PHASE-20-INSTAGRAM-GRAPH-PLAN.md` records the separate authorization) | same docs |
| The September audit's blocking items were closed across Phases 1–4 | `IMPLEMENTATION-TRACEABILITY.md`; §4 below |

### Next delivery milestone — the first ten Hong Kong shops

Run P22 and the opening weeks of P23 as one pilot. Start with an unanswered review in the owner’s shop. Follow the journey from verified sign-in through editing, approval and first copy or export. In subsequent weeks, record whether the owner returns to deliver a different task and how much help it takes.

| Deliverable | Acceptance evidence |
|---|---|
| A releasable candidate | The release matrix passes on the authorized commit. The hosted check confirms the owner reaches their own shop and a repeated export counts once. |
| A working weekly pilot | One approved staff email reaches its inbox. Ten eligible Hong Kong owners are enrolled through the existing importer with stable assignments. The first dated decision pack records the cohort and cutoff. |
| A product decision from the first 30 days | Review deliveries, missing task evidence, time to first delivery, and staff effort alongside the observed sessions. When the same obstacle occurs in at least three of ten sessions, fix that step and verify it with subsequent owners. Otherwise continue collecting observations. |

Allow one to two working weeks from hosting, mail and recruitment authorization to the first hosted readout. Each owner’s 30-day window starts at enrolment. The first ten inform usability and operating cost. G2 uses the first 100 eligible owners who reach day 30. [Pilot measures and decision record](../../ux/owner-weekly-pilot.md#record-the-g2-decision)

### From the first ten shops to a decision on 100 owners

Use the first observed onboarding session from each of the first ten consenting enrolled shops to choose the next owner-facing change. If the ten span enrolment weeks, keep the dated worksheet sets and bring those ten records together for the decision. Record each owner’s opportunity to encounter the step, the help they received and their outcome. Keep follow-up observations after a fix in a separate set. For an obstacle seen in at least three sessions, add a regression check and observe subsequent owners attempting the same step. Record whether more owners finish unaided and how long it takes. Keep the original observations with the dated change.

Recruit in two Hong Kong districts through approved opt-in channels. Each week, save the cohort report at an exact UTC cutoff with the [acquisition and staff-time figures](../../ux/owner-weekly-pilot.md#add-the-acquisition-figures-to-a-weekly-pack). These show first deliveries and qualifying repeats alongside the work required to recruit and verify each group, including time spent on unsuccessful invitations. Preserve the separate observation minutes and any documented cost allocation. Earlier weekly packs stay available when the product or recruitment mix changes.

At day 30 for the hundredth eligible owner, record G2 using the fixed decision below. If it passes, scope one opt-in partner comparison for the 1,000-owner pilot using measured cost and staff time per return. If it misses, interview five to eight consenting owners across first-delivery and repeat outcomes. Record the next intervention and give any follow-up cohort its own dates. [G2 decision record](../../ux/owner-weekly-pilot.md#record-the-g2-decision)

## 2. Gates

| Gate | Question | Pass condition | Evidence artifact |
|---|---|---|---|
| **G0 Hosted** | Does it behave the same outside localhost? | Hosted acceptance matrix passes once against a real origin and database, with migrations through `0031` applied and readiness green | Hosted acceptance checklist, signed with origin and date; `neon:readiness` output |
| **G1 Staged mail** | Does one weekly email arrive, correctly? | One weekly send from the Monday enqueue window, with a matching provider receipt recorded within the week, one arrival at the approved staff address, correct locale, working unsubscribe, and expected hold outcomes | Completed [staff send record](../../operations/weekly-task-email.md#record-the-staff-send-g1) and dispatch response |
| **G2 Pilot decision** | Do independently onboarded owners return and deliver another task? | At least 40 of the first 100 eligible, verified, independently onboarded HK owners deliver a **different** task at least 168 hours after the first delivery and before day 30 from enrolment. Decide once all 100 have matured. Owners with zero deliveries stay in the denominator. | `report:pilot` output plus the weekly decision pack and exclusion counts |
| **G3 Scale** | Does it hold at 10×? | 1,000 active owners with no per-owner manual work, budgets green under load, support queue bounded | Load report, budget run, support sample |
| **G4 Integration** | Can a shop get an image *inside* Kinnso? | One verified provider run: submitted, stored privately, costed, recoverable after failure, bound to an approved version, no duplicate paid submission | Provider run record + cost line + storage audit |

## 3. Phases and work items

Estimates are engineering days unless stated. “Verify” names the real command or check.

### P22 — Make it real: deployment, staged mail, enrolment (1–2 weeks)

| ID | Work | Acceptance | Verify | Days |
|---|---|---|---|---|
| P22.0 | Select the reviewed commit for deployment and run the release matrix on that commit. | Clean working tree and release evidence naming the authorized SHA | `git status --porcelain` and the [candidate evidence](PHASE-22-LAUNCH.md#current-handoff). The 1 December matrix covers `d077936a`. Later acquisition reporting has its own regression evidence. | At candidate selection |
| P22.1 | Choose the hosted target and database; deploy the committed tree **built with `NEXT_PUBLIC_SITE_URL`/`APP_ORIGIN` set to the deployed origin** and a reachable `NEON_AUTH_BASE_URL` (both proven necessary by the 23 Nov rehearsal) | Origin serves the app; environment variables from `.env.example` reviewed and set | Hosted smoke of sign-in and one owner page; `tests/env-example-parity.test.ts` proves every direct runtime env read is documented (private Blob storage included) | 1–2 |
| P22.2 | Hosted schema: apply pending migrations through `0031` with the migration runner, then run readiness and missing-columns checks | `schema:ready` with expected host/database; no missing columns | `neon:readiness`; `db:missing-columns-sql` output against hosted | 0.5 |
| P22.3 | Hosted acceptance matrix, including the routes Phase 21 changed (cron dispatch, my-mail-preferences, notifications) | Matrix passes once; findings fixed | Sign the [hosted acceptance matrix](../../audits/acceptance-matrix.md) for the candidate. Run `launch:check --origin <origin> --expect-closed-billing` for 14 public probes, including unsigned cron, anonymous mail preferences and closed Growth billing. | 1–2 |
| P22.4 | Staged mail: approval `2026-11-mail-v3`, provider variables, staff-only allowlist, one Monday observation | One audited send; no widening | Checklist §23 plus `docs/operations/weekly-task-email.md` queries | 0.5 + wait |
| P22.5 | Documentation correction recorded in §4: point `ARCHITECTURE.md` at `neon/migrations` and the current count | Doc matches the repo | Diff reviewed; link check | **done 23 Nov** |
| P22.6 | Enrol the first cohort with the CSV importer; arms assigned once | 10 enrolled owners visible, gate query runs | `report:pilot-enroll --preview` shows the CSV line, the proposed outcome, changed fields, arms and G2 enrolment criteria. Then `--apply` and `report:pilot`. Both import modes were verified on disposable PostgreSQL. | 0.5 |
| P22.7 | Confirm closed-billing presentation and the primary metric still hold | Pricing page shows the honest closed state; metric definition unchanged | Run `launch:check --expect-closed-billing` against the authorized candidate after P22.1. `pilot:local --check` exercises the same pricing probe locally. Repeat the commercial and value-report checks on the deploy commit. | 0.5 |

**Out of scope:** new features, publishing, anything from P26 onward.

**Exit:** G0 and G1 passed; the first readout produced from the real database.

The launch owner selects the staging origin, database and Auth target. The mail operator needs an approved sender and one allowlisted staff inbox. Recruitment starts after G0, G1 and recruitment approval.

### P23 — Run the cohort and read the decision (weeks 1–8, mostly operations)

| ID | Work | Acceptance | Verify | Days |
|---|---|---|---|---|
| P23.1 | Weekly readout: named-week activity, cumulative gate progress, arm comparison, round-trip funnel, exclusions | One readout per week, same definition, dated | `report:pilot` | 0.5 total |
| P23.2 | Weekly decision pack: one dated file per week with numbers and the query that produced them | A decision is reviewable from the pack alone | `report:pilot --pack <dir>` includes the source queries, bind values and an aggregate replay for G2 and named-week activity. It reconciles the selected denominator with the four exclusion counts and breaks out first deliveries without qualifying repeats. Weekly runs still need the cohort. | 0.5 total |
| P23.3 | Observe 10 enrolled onboarding sessions, record hesitations and fix repeatable defects | Defect list with opportunity and repeat counts, plus verification for each fix | [Observation tally](../../operations/pilot-observation-log.md#after-ten-sessions) and a spec or test per fix. `pilot:local --worksheet-check <file>` checks each record against the current guide before it joins a set, and `pilot:local --worksheet-tally <folder>` fills the reviewed, available, unavailable and unknown columns per set. | 1–2 |
| P23.4 | Record a reason before widening and monitor holds, dead letters and pending claims | Allowlist changes each have a written reason | [Weekly outbox check](../../operations/check-weekly-task-mail.sql) and [allowlist change record](../../operations/weekly-task-email.md#record-an-allowlist-change) | ongoing |
| P23.5 | Keep assigned arms and the first 100 matured owners fixed across imports | Re-imports preserve enrolment order and arm. New eligible rows cannot displace the first 100 after maturity. | Enrolment CLI output and gate query. Concurrent-import rehearsal verified locally. | 0.25 |

**Exit:** denominator matured; decision pack completed against G2; decision meeting held.

Use the [acquisition and staff-time summary](../../ux/owner-weekly-pilot.md#acquisition-review-for-the-decision-meeting) to review costs and operator effort alongside the decision pack.

**Needs from you:** recruitment channels, operator hours, the decision meeting date.

### P24 — Act on the decision (branches, 1–3 weeks)

- **G2 met →** P25 starts with the decision pack attached.
- **G2 missed →** diagnose before building. Use the decision pack’s breakdowns of owners without a qualifying first delivery or repeat, the time to first qualifying delivery, the photo-backed and text-only caption counts, and 5–8 qualitative interviews. The repeat breakdown separates a single recorded delivery, further deliveries of the same task, and a different task delivered before 168 hours. The timing section shows how many first deliveries left no qualifying slot before day 30. Verify one or two fixes and preserve the original first-100 result at its saved cutoff. Record any proposed follow-up measurement with its own cohort, dates and approval before considering expansion.

**Exit:** a written decision naming the next phase and the evidence for it. Use the [G2 decision record and interview prompts](../../ux/owner-weekly-pilot.md#record-the-g2-decision).

### P25 — Scale readiness: 1,000 owners without heroics (3–4 weeks)

Precondition: G2 met.
The remaining work is grouped into three shippable slices, with the decisions that gate them named: [P25 slice plan](P25-SLICE-PLAN.md).

| ID | Work | Acceptance | Verify | Days |
|---|---|---|---|---|
| P25.1 | Commercial contract at 1,000: allowance enforcement, billing reconciliation, refund/comp paths | No drift between contract, migration literal and UI | `lib/commercial/contract-migration-drift.test.ts`; `ops:check-allowances --host` `--database` and `--period` flag usage rows recorded past the plan allowance and rows whose stored allowance no longer matches the contract, exiting non-zero on attention; refund and comp paths still need a written policy | 2–3 |
| P25.2 | Teams and multi-location under load: seats, scope enforcement, invite acceptance | Scope violations rejected under concurrent load | Existing integration suites plus a load run | 3–4 |
| P25.3 | Operations without per-owner work: enrolment automation, scheduled reports, alerting on dead mail and stuck runs | 1,000 owners with no per-owner manual step | `ops:run-health --host` and `--database` read dead mail, retries that used their budget, an outbox that has not moved in 24 hours and open runs past the reaper threshold, exiting non-zero on attention; the ops runbook dry run still needs hosted wiring | 3–4 |
| P25.4 | Performance: JS budgets, list pagination, index review against real query plans | Budgets and p95 queries within target | `build`; `test:js-budget`; `EXPLAIN ANALYZE` review | 2 |
| P25.5 | E5 completion check: confirm `CLAUDE.md`'s legacy sections read as historical evidence, not instructions (the `ARCHITECTURE.md` rewrite itself was done on 23 Nov, P22.5) | A new reader is not misdirected | Part B and the Supabase migration section now open with a banner naming the Neon operating contract and the retired steps; `tests/docs-claims.test.ts` fails if either banner disappears or moves below the first phase | 0.25 |

**Exit:** G3 passed.

### P26 — AIGC inside Kinnso (blocked on inputs; 8–12 days once they exist)

| ID | Work | Acceptance |
|---|---|---|
| P26.1 | Provider client with server-held credential; tool chosen by stable identifier | One authenticated call from a server route, never from the browser |
| P26.2 | Async run lifecycle: submit, correlate, poll or callback, timeout recovery, idempotent paid submission | A killed run leaves no duplicate charge and no orphan row |
| P26.3 | Private derivative storage linked to the original asset and the shop; previews unsigned | Storage policies proven private |
| P26.4 | Cost metering per attempt, separate from allowance, with a per-owner cap | Cost line reconciles with provider usage |
| P26.5 | Approval binding: image and caption become one immutable approved version; editing either resets approval | Approval tests cover both reset paths |

**Exit:** G4 passed. Nothing starts before the credential **and** a verified run/response contract exist.

### P27–P30 — Later, each with its own precondition

- **P27 More tools** (rolling): poster layout, menu layout, model/product composition, short video. Every tool needs four proofs before it becomes an owner action: form reachable, inputs documented, output inspected on a shop-approved sample, cost known.
- **P28 Instagram publishing:** separately authorized per `PHASE-20-INSTAGRAM-GRAPH-PLAN.md`; remains a separate audited transition after approval.
- **P29 Second market and sectors:** Taiwan QA (locale, currency, LINE) then non-food sectors; measured decision, not an assumption.
- **P30 100k architecture:** cost per active owner, support automation, data lifecycle, provider failover, abuse controls. An architecture programme, not a feature.

### Expansion decisions after G2

For expansion, count a verified person once across their shops when they complete a qualifying task in the preceding 30 days. Report active locations and paying workspaces separately. The first-100 G2 cohort keeps its own fixed repeat definition. [Owner metric and channel economics](../../ux/owner-weekly-pilot.md#what-makes-each-distribution-stage-affordable)

| Target | Development and field work | Evidence for the next investment |
|---|---|---|
| 1,000 active owners | After G2 passes, compare direct recruitment with one opt-in partner using the same offer. Engineering exercises P25 at the observed workload and operations records actual support demand. | Product and operations review mature returns per 100 distinct invitations where reach is known, HK dollars and staff minutes per qualifying repeat, the support queue, and G3 load results. Seek a second independent partner to reproduce the economics before projecting network-wide reach. |
| 10,000 active owners | Repeat the channel in additional districts. Test one adjacent sector or Taiwan cohort at a time with its own verification, language, pricing and channel baseline. | Product and finance review deduplicated reach, 30/60/90-day retention, paid conversion, contribution margin and staff capacity by cohort. Fund the next rollout where the observed economics and capacity support it. |
| 100,000 active owners | Use measured channel overlap and churn to forecast monthly new and reactivated owners. Engineering tests peak task queues, approval and delivery retries, provider spend limits and recovery against that workload. | Reconcile the rolling 30-day owner count with delivered work. Operations and finance compare forecast and actual acquisition, churn, support hours and contribution. If a channel falls short, size the next cohort to the demonstrated capacity. |

## 4. Audit register — what is actually closed

| Item | Disposition | Where recorded |
|---|---|---|
| B7 pricing and allowance contract | **Closed** (commercial contract, closed-billing honesty, allowance drift guard) | `PHASE-3-REPORT.md` P3.3, §“commercial contract” |
| D7 primary metric and funnel | **Closed** — metric counts distinct locations with a `counted` delivery; demo and internal excluded | `PHASE-3-REPORT.md` P3.4; `scripts/report/value-queries.ts` |
| E1 offers / promotion workflow | **Closed** | `IMPLEMENTATION-TRACEABILITY.md` P4.1 |
| E3 (F-30) Fix Pack card without a generator | **Closed** — replaced by the work-packs path; `agent_runs` never written | `IMPLEMENTATION-TRACEABILITY.md` P4.2 |
| E4 publishing connector | **Built behind a decision**, not started operationally | `PHASE-20-INSTAGRAM-GRAPH-PLAN.md`; DEC-13/DEC-14 |
| E5 stale `ARCHITECTURE.md` / Supabase prose | **Closed 23 Nov** — the doc was still describing the 2026-09 shared-Supabase design. It now states the Neon Postgres migration path, Neon Auth, private Vercel Blob, the `sme_app_runtime` + `server_application` isolation, and carries a historical note that `supabase/` is evidence only. Remaining check: confirm `CLAUDE.md`'s legacy sections read as history (they are labelled so by its own contract) | `docs/integration/ARCHITECTURE.md`; plan P22.5 |

## 5. Risks

| Risk | Likelihood / impact | Mitigation | Trigger to act |
|---|---|---|---|
| Owners signed up by hand do not return (G2 missed) | Med / High | Diagnose, do not expand; interviews; fix first-task friction | 4 consecutive weeks below trend |
| Mail misconfiguration reaches a real customer | Low / Very high | Two closed flags, allowlist, staged send, hold reasons visible | Any send outside the allowlist |
| Hosted schema drifts from migrations | Med / High | Readiness + missing-columns on every deploy | Readiness not ready |
| Fimmick contract differs from the pilot's manual flow | Med / High | Verify one real run before building P26; treat failure shapes as first-class | Contract test fails |
| Pilot measurement contaminated (arm changes, denominator drift) | Low / High | Arm frozen at enrolment; denominator frozen at first 100 matured | Any re-import that would move an arm |
| Cost per owner rises with generations | Med / Med | Cost metering before broad release; per-owner cap | Cost per delivery above the unit-price assumption |
| Test gates flake under machine load | High / Low | Treat a rotating failure set as environmental; a repeating failure as real | Same file fails twice |
| A deployment ships an uncommitted tree (31 new, 93 modified paths at 23 Nov) | High / High | P22.0 commits and gates first; the deploy records the commit SHA | Any deploy whose SHA is older than the tree under review |
| Support load grows faster than owners | Med / Med | Ops tooling before 1,000; alerting on dead mail and stuck runs | Support queue growth outpaces onboarding |

## 6. Decision register

| Decision | Current state | Default until decided | Recorded in |
|---|---|---|---|
| Hosting target and database | Not chosen | None — blocks G0 | `docs/integration/DEPLOY.md` |
| Mail provider approval and sender identity | Not approved | Mail stays shut (two flags) | runbook |
| Pilot recruitment channel and incentive | Not decided | None — owner's call | pilot doc |
| First weekly send | One approved staff recipient in the Hong Kong Monday window | Record a separate approval before widening recipient scope | [Staff send record](../../operations/weekly-task-email.md#record-the-staff-send-g1) |
| Instagram publishing authorization | Not granted | Publishing stays disabled; export only | DEC-13/DEC-14; Phase 20 plan |
| Fimmick commercial terms for generations | Unknown | Per-owner cap, metered, no unmetered path | this document, P26 |

## 7. Verification matrix

| When | Commands |
|---|---|
| Every change | `typecheck`, `lint`, `test`, `test:secret-boundary`, `test:no-supabase`, `test:no-self-service-claim` |
| Schema or catalog change | `db:verify`, `db:types`, `db:missing-columns-sql`, then `test:integration` |
| UI or copy change | `build`, `test:js-budget`, and `test` (its `test/visual/` cases check style moves) |
| Before any deploy | all of the above plus the hosted acceptance matrix |
| Mail change | `test:integration` (weekly file), runbook queries on a fixture |

## 8. Pilot execution and decision owners

| When | Accountable role | Work and completion evidence |
|---|---|---|
| When the 錦汶館 owner and facilitator agree a time | Facilitator | Run the laptop practice with consent. Check the private worksheet, including help and the last step the owner completed. Keep practice in its own set. |
| First 1–2 working days after the staging target and deployment are approved | Release engineer | Verify the selected SHA, deploy to the chosen origin, apply migrations through `0031`, and sign the G0 matrix against the expected database and Auth target. Include the signed-in owner’s first copy and a replay that leaves usage unchanged. |
| First approved Hong Kong Monday window after G0 | Mail operator and staff recipient | Record the provider receipt, inbox arrival, locale, task link, unsubscribe result and control holds for G1. If the window is missed, use the next approved Monday. |
| After G1 and recruitment approval | Pilot operator | Use the [shared Cantonese invitation](../../ux/owner-weekly-pilot.md#cantonese-invitation-for-the-live-pilot) in two chosen districts. Preview and apply each verified enrolment before the first delivery. Save a dated pack each week. |
| At ten observed enrolled sessions | Facilitator, product owner and engineer | Count each obstacle once per session. At three or more of ten, choose the recurring step, ship a regression-tested fix and observe subsequent owners who encounter it. Compare unaided completions, opportunities and elapsed times. Below three, record the findings and continue observing. |
| When the hundredth eligible owner reaches day 30 | Product owner | Sign the G2 decision using the frozen cohort, original cutoff, qualifying repeats, help, staff minutes and acquisition costs. Follow the met or missed branch in P24. Earlier weekly readouts stay provisional. |

## 9. Capacity and cost assumptions

- Estimated engineering effort is 3–5 days for P22, 2–3 days spread across the cohort for P23, and 10–15 days for P25 once G2 passes. P26 adds 8–12 days after its provider inputs arrive. Set a G3 date from measured recruitment and retention at the first 100. The 100th eligible owner needs a full 30 days before the P25 decision.
- Budget 2–3 operator hours per week initially for readouts, support and enrolment checks. Compare the estimate with recorded recruitment and follow-up minutes each week. Record observation time separately.
- Budget weekly mail from eligible recipients with actionable tasks, the batch cap and the provider’s actual rate. The staff send supplies the first delivery receipt.
- Generations: unknown until Fimmick's terms are confirmed; P26 does not start without a metered cap.

## 10. Change control and definition of done

- Migrations stay additive and re-runnable; never edit an applied file.
- A phase is done only when its gate evidence exists **and** the verification matrix above is green on the tree that will be deployed.
- Any change to the pilot's measurement (gate wording, arm, denominator) requires a written amendment in the pilot doc and a re-read of past reports — do not silently redefine.
- Mail flags never widen in the same change that fixes a mail defect.

## 11. What I recommend against

- **Building P26 before G2.** The most expensive item on the list; the pilot may say owners do not return.
- **Expanding the cohort to fix retention.** It multiplies the same problem.
- **Widening mail before one staged send is audited.** A wrong mail is unrecoverable.
- **Re-opening closed audit items (B7, D7, E3) as “debt”.** They are closed with evidence; rework them only if a hosted check contradicts the evidence.
- **Treating a rotating set of test timeouts as a regression.** Check memory pressure first; a repeating failure is real.

## 12. Change log

| Version | Change |
|---|---|
| v1 (23 Nov) | First plan: phases P22–P30, gates, first ten days. |
| v2 (23 Nov) | Corrected the audit register after reading `IMPLEMENTATION-TRACEABILITY.md` and `PHASE-3-REPORT.md`: B7, D7 and E3 are closed; E5 narrowed to a concrete `ARCHITECTURE.md` correction. Added work-item tables with acceptance and verify commands, risk and decision registers, verification matrix, capacity assumptions and change control. |
| v3 (23 Nov) | Executed P22.5: `docs/integration/ARCHITECTURE.md` rewritten to the current seams (Neon Postgres and the 26-file migration history, Neon Auth, private Vercel Blob, `sme_app_runtime` + `server_application` isolation, legacy service as a separate deployment). E5 moves to closed; P25.5 shrinks to confirming `CLAUDE.md`'s legacy labelling. |
| v4 (23 Nov) | Built the P23.2 decision-pack tooling ahead of the cohort: `report:pilot --pack <dir>` writes one dated, self-contained `pilot-<cohort>-<week>.md` with the gate wording, target, reproduction command and non-claims; it refuses to overwrite a week unless `--force`. Covered by 9 unit tests, a CLI refusal case and a real-schema integration write. |
| v5 (23 Nov) | P22.3/P22.4 prepared: `launch:check` gained two fail-closed probes (unsigned cron request → 401 `unauthorized`; anonymous member mail preference → 401 `unauthenticated`), now 13 probes; fixed a **stale approval value** in `DEPLOY.md` and the hosted checklist (`2026-10-mail-v2` would have left all mail closed after Phase 21 raised the template version to `2026-11-mail-v3`); added checklist §23 for the staged weekly send. |
| v6 (23 Nov) | P22.1 environment readiness: audited every direct `process.env` read and found three undocumented variables — `BLOB_READ_WRITE_TOKEN` / `BLOB_STORE_ID` (private storage, without which assets and evidence fail closed) and `STUDIO_HEALTH_TOKEN` (operator probe), plus test-only `SME_TEST_IDENTITY*` and the preview-branch script inputs. All are now in `.env.example`, guarded by a new parity test; checklist §9 names the storage requirement. The fixture identity was already fail-closed in production, so no code change was needed there. |
| v7 (23 Nov) | Added **P22.0**, a commit gate: the tree holds 31 new files and 93 modified paths, and a git-based deploy would ship only committed content — so the deploy target must be a gated commit, not the directory. Added the observation-log template (`docs/operations/pilot-observation-log.md`) P23.3 needed, with a repeat rule that keeps single observations from becoming fixes, and moved it into the opening ten days. |
| v8 (23 Nov) | P22.0 closed: committed the tree as `d2d73130` (125 files after a clean `git status`) and fixed a real time bomb the gate exposed — the weekly-mail integration fixture hard-coded a week whose Monday had passed, so its rows were already expired; `b2e87fb0` derives week and expiry from the clock. Gates on the committed content: typecheck, lint, build, `db:verify`, 599 files / 7,354 tests with a 25s budget (the default 5s run's four failures were load-only and pass in isolation), and 66 files / 688 integration tests. Evidence: `PHASE-22-LAUNCH.md`. |
| v9 (23 Nov) | G0 rehearsed before paying for a hosted origin: 13 public probes ran **13/13** against the full acceptance environment (real Next server, fixture identity, owned Postgres), and 10/13 against a bare `next start` of the production build. The three gaps were configuration, and two are now P22.1 requirements: build with `NEXT_PUBLIC_SITE_URL`/`APP_ORIGIN` set to the deployed origin, and point `NEON_AUTH_BASE_URL` at a reachable Auth endpoint (the mail-preference probe doubles as an Auth reachability check). Evidence: `PHASE-22-LAUNCH.md`. |
| v10 (23 Nov) | P22.7 local half: 71 pricing, commercial and metric unit tests and 13 Neon value-report integration tests passed on the deploy commit. The Growth card shows closed billing, the allowance matches the contract and the primary metric keeps its definition. The hosted read-through remains with P22.1. |
| v11 (24 Nov) | The next milestone is a local session with a consenting shop owner. The facilitator can check the machine before the session with `pilot:local --preflight`. |
| v12 (24 Nov) | Migration `0030` records when new mail assignments take effect. Reports keep earlier mail and unknown assignment timing visible outside arm totals. |
| v13 (2 Dec) | Finished the first-ten and first-100 execution plan, aligned the staff send with its Monday window, and specified the evidence for the 1,000, 10,000 and 100,000 active-owner decisions. The acquisition pack reports matched staff minutes per qualifying repeat. |
