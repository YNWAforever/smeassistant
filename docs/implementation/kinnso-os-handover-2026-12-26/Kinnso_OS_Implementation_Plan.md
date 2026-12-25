# Kinnso OS implementation plan

**Merchant app · [YNWAforever/smeassistant](https://github.com/YNWAforever/smeassistant) · 25 December 2026**

This standalone edition includes the engineering specifications, UX states, release decisions and verification runbook below. Relative paths refer to the companion ZIP.

## What the owner should be able to do

A Hong Kong café owner should find the correct location, understand why Instagram data is missing and finish one useful task on a phone. When the owner returns, they should see the same approved version and what changed since the last comparable scan. A Taiwan salon should complete the same journey in Traditional Chinese without inheriting the café’s market, contacts or Google connection. A Google reply pilot should let the owner verify exactly what reached a selected review.

**Release recommendation.** Keep the assisted pilot. Build the fixes in an isolated checkout. Hold broad checkout, unattended scans, live maintenance and publishing for separate decisions. The first engineering milestone is a failed Highlights request that produces no false deduction or owner task.

## Baseline and decisions

- At handover, [main](https://github.com/YNWAforever/smeassistant/commit/8fbc56891c8f1630e70386d02d99e6dbf7fe145f) still matched the audit. The [historical CI run](https://github.com/YNWAforever/smeassistant/actions/runs/51432959140) is context for that code only. A subsequent dirty diff, branch, deployment or provider configuration needs its own evidence.
- The December hosted records cover specific MCP and Studio paths. A current OTP → claim → approval → receipt → comparison journey is outstanding. A deployed alias alone does not establish which commit is serving it.
- Keep the current Next.js app, Neon repositories, approval flow, Studio and scorer. The active interface has Today, Tasks, Kinnso, Results and Business. Add no new top-level destination. Preserve owned PostgreSQL tests and both CI jobs.
- This plan refines the original audit. B06 deals with reminders. Each real scan still requires a separate owner decision. B07 changes local dispatcher behaviour. Scheduling stays absent under DEC-10. B09–B10 implement the Google interaction against fixtures with live writing off. Hosted execution and the upstream scorer release are separate dependencies.
- Estimates assume two full-stack engineers, shared QA and familiar local fixtures. They exclude third-party waits, changes in another repository and service operations. Re-estimate after the first red tests. The work is sequenced for a single Codex session as well as a two-person team.

## Sequence and review boundaries

| Order | Ticket and coverage | Local result at review | Days |
|---|---|---|---:|
| B01 | N2 · F01 | IG evidence containment (`specs/EVIDENCE.md`). Failed and private inputs cannot invent work. | 2–3 |
| B02 | N2 · F09, F10 | Search and measurement (`specs/EVIDENCE.md`). Separate mentions, citations, Maps and verified applications. | 4–5 |
| B03 | N1 · F02, F03 | OTP and ownership (`specs/ACCESS.md`). Verify the exact destination and roll back a failed attachment. | 4–5 |
| B04 | N1 · F04, F14 | Public entry (`specs/ACCESS.md`). One search box and an actionable assisted path in both markets. | 1–2 |
| B05 | N4 · F11, F15 | Delivery and queue (`specs/RECEIPTS.md`). One count, exact version, local retry and consistent queue. | 3–4 |
| B06 | N3 · F05, F07 | First reminder and input (`specs/RECHECK.md`). Opt in before a first manual recheck and use current branch details. | 2–3 |
| B07 | N3 · F06 | Dispatcher (`specs/RECHECK.md`). Deduplicate, bound work and preserve unknown outcomes. | 3–4 |
| B08 | N3 · F08 | Comparison recovery (`specs/RECHECK.md`). Recover an owned baseline using stored evidence alone. | 2–3 |
| B09 | X1 · F12, F11 | Single review (`specs/GOOGLE_REPLY.md`). Choose the review first and bind an immutable answer. | 5–7 |
| B10 | X1 · F12, F11 | Simulated publication (`specs/GOOGLE_REPLY.md`). One write intent, read-back, safe uncertainty and once-only usage. | 4–6 |

**Launch fixes** require an estimated 21–29 combined engineer-days across two to four weeks. **The reply pilot** adds 9–13, for **30–42** total. Elapsed calendar time depends on available engineers, release gates and provider decisions.

### Suggested staffing

| Window | Engineering stream A | Engineering stream B | QA checkpoint |
|---|---|---|---|
| Week 1 | B01 and search evidence fixtures | B03 and initial market-specific fixtures | Capture failing cases on the actual branch before changing behaviour. |
| Week 2 | Finish B02, then B08 once inputs are stable | B04 and B05 | Both shops complete an interrupted sign-in and recover a delivery. |
| Weeks 3–4 | B06 then B07, using one migration owner | Finish B08, cross-market regression and mobile checks | Show one reminder, one consent, one admitted job and one scoped comparison. Collect release evidence separately. |
| Following iteration | B09 binding, SQL transitions and evidence limits | B09 mobile picker and provider simulator, then B10 with stream A | Verify success and uncertainty with simulated remote state and once-only usage. |

The default single-agent order is B01 through B10. Use work_orders.csv (`work_orders.csv`) for local dependencies. Parallel work is optional. Give one person ownership of the next migration number, typed schema and generated files. Coordinate changes to `lib/workspace/queries-pages.ts`, shared dictionaries and tests. Never combine unrelated refactoring with a behaviour fix.

## Cross-cutting contracts

| Decision | Required implementation |
|---|---|
| Identity | Check actor, permitted location, workspace, current role, plan and operation server-side. A locale change cannot alter HKD/TWD, listing identity, channel or ownership. |
| Evidence | Preserve source, observation time, coverage and limitations. Use the six existing fact types. Never turn missing evidence into zero. One measured independent provider can support details while the composite remains null. |
| Version | Each meaningful edit, target change or grounded-fact revision requires a new draft and approval. Approval never starts a channel operation. |
| Accounting | Count only the first qualifying delivery per exact version. Preserve the server receipt across local failures. Separate generation cost, delivery usage and independently verified remote state. |
| Recovery | Distinguish rejected before work, committed, pending and unknown. A lost response mandates reconciliation. Do not repeat a provider action to resolve uncertainty. |
| Persistence | Preserve disparate action, run, approval, delivery and measurement states. Derive display phase. Append durable events for decisions. Reuse existing transaction-aware repositories. No network calls under database locks. |
| Schema | Inspect the latest journal and effective SQL definitions first. The audit had 29 migrations. Allocate the next free ordinal at implementation time. Append only, use existing restricted-role grants and policies, mirror typed schema and regenerate types. No edits to historical SQL or broad data backfills. |
| Rollback | Prefer additive schema and a compatible application rollback. Keep uncertain intents recoverable and older versions readable. Withdraw affected features individually. A rollback must never restore fabricated scores or permit legacy bundles to publish. |

## Pilot decision after local verification

Use the release decisions (`RELEASE_DECISIONS.md`) separately. A sensible first cohort is five HK and five TW shops, including businesses with few reviews. This is a proposed recruitment target. No outreach is included. Keep all invited shops in the funnel and separately report those eligible for each integration.

| Question | Measure from first-party records | Avoid |
|---|---|---|
| Can the owner start? | Eligible completed claims divided by eligible claim starts. Report assisted requests separately. | Treating requests as confirmed ownership |
| Can the owner finish? | Median time from workspace entry to first counted approved delivery. Include the share with no delivery. | Counting approval or generation alone |
| Will the owner return? | Distinct eligible locations completing a second consented scan with comparable evidence divided by locations due. Split incomparable and failed observations. | Treating a queued reminder as a return |
| Has the channel action happened? | Matched read-backs for new reply intents, plus separately unresolved and existing replies. | Counting exports or pre-existing replies as published |
| Is the product valuable? | Record confirmed enquiries, bookings and merchant renewal intent separately by market. Show sample size and unavailable data. | Equating taps with bookings or promising causal sales uplift |

**Where to invest afterwards.** If verified review volume is low or provider access is delayed, prioritise X2 in-app monthly proof and X3 confirmed business facts. X4 follows for WhatsApp, LINE and booking outcomes. X5 covers the test map and scoped Results reads. X6 needs repeat comparable observations. L1–L3 cover local listing consistency, capacity-aware offers and further publishing, including the IG account-lock repair. These require a new scope decision. The original 13-item backlog and all 17 findings remain in `audit/`. Only N1–N4 and X1 are implementation orders in this pack.

## Definition of a complete handoff

For every local batch supply changed paths, before/after proof, tests actually selected, failures and untested coverage, data effects, rollback and unresolved prerequisites. Demonstrate the final diff against the two owner journeys in qa/RUNBOOK.md (`qa/RUNBOOK.md`). Keep fixture verification, hosted acceptance, deployment, channel activation and evidence of an outcome as separate statuses. If a dependency remains, leave the safe behaviour in place and identify the first unfinished case.


---

# Evidence integrity · B01 and B02

**Outcome.** The café sees which checks were measured, which could not run and which improvements have evidence. A cheaper provider response must never manufacture an owner problem.

## B01 · Contain false IG deductions

**Reproduce.** Compare the recorded `ig-ok`, `ig-http503`, `ig-empty` and `ig-private` cases in `audit/ig-results.json`. Both failure and valid empty produced 70 on the audited IG module. The private control produced 35. Port inputs to native fixtures with dependency injection. Assert states and downstream effects instead of hard-coding a replacement score.

**Trace.** `lib/scan/run.ts` injects `resolveScanCollector()` into `processScan`. The vendor collector in `packages/scan-engine/src/collect-providers.ts` catches failed subrequests and creates empty arrays. A private profile can set available true with no public raw profile. The processor scores the collection before calling the execution store. The IG scorer is in `packages/scoring/src/modules/ig.ts`.

1. Add an app-owned, pure adapter around the collection input in `lib/scan/` before the scorer sees it. Test this through the actual processor with injected provider results and store. Keep fixture data on the same validation path. Preserve unrelated providers and their recorded source information.
2. Treat failed, unsupported, hidden, private, malformed and ambiguous inputs as unavailable for the affected calculation. Never infer success merely from an empty array, follower count or a zero. Where the pinned API has erased provenance and a safe field-level omission cannot be represented, withhold the affected IG module using the existing unavailable contract. Keep provenance as a non-sensitive reason in the app-owned read model where supported. A genuinely empty result may be withheld during containment. It must not produce an unverified missing-content task.
3. Exercise the dependent trust computation, coverage, report, `lib/workspace/metrics.ts`, action derivation and comparison. No secondary trust deduction, legacy zero or suggested task may leak back from raw IG fields. Keep the verified independent channels. Preserve the scorer’s null composite when fewer than two qualifying channels are measured. Do not add 15, reweight the composite in the UI or invent a failure reason.
4. Mark affected ambiguous historical observations as limited at read time. Keep the stored record untouched. Reject comparisons across incompatible evidence definitions. If the existing unavailable contract still creates a downstream penalty, withhold the affected claim and leave the upstream dependency explicit.

**Durable follow-up V01.** The source supplier is pinned at `b9b4151fb89217a926e38f187873b5ff9f10f90f` on this baseline. Supply an upstream change request covering per-signal state, observed count, provenance, private responses, media fallbacks, dependent trust, fixtures and scoring-version compatibility. Preserve the app's five normalised provider states. Follow the package VENDOR.md instructions together only when an approved upstream revision exists. No upstream writes, manual vendor edits or invented supplier commit. The local exit is safe omission. Durable distinction between HTTP failure and verified empty needs V01.

## B02 · Give every result its real meaning

**Search.** Start in `lib/report/scan-metrics/search.ts` and `lib/workspace/metrics.ts`. The report already normalises full `aeo.merchant_performance.runs` and chooses legacy `aeo.serpapi_runs` only if the full property is absent. Extract or share the server-only parser. The comparison helper returns presence outcomes, so preserve validated rank and citation provenance in the shared intermediate result before grouping. Do not send raw provider objects, unsliced queries or private comparison keys to the browser.

| Input | Expected meaning |
|---|---|
| A real answer mentions the brand, with a complete source list containing no matching merchant reference | One mention, zero explicit matching citations |
| A real answer has a mention but source completeness is unknown | Mention measured, citation unknown |
| Supported answer contains a verified merchant source | Count at most one cited answer for that query even if the URL repeats |
| No AI answer, unsupported engine or failed run | Preserve distinct reason. Exclude it from the answered denominator. No citation zero inferred |
| Maps rank 3, organic rank 4, no validated local-pack row | Show 3 for Maps and 4 for organic in their own contexts. Local pack stays unknown |
| A competitor appears in prose | No “ranked above” claim without rank evidence |

Use new, versioned metric keys and denominators in the existing snapshot JSON. Keep old keys readable as legacy. Never relabel old mentions as verified citations. Match workspace, location, listing identity, scoring and metric definitions, query, engine, surface, request context (market, language, device, location and anchor). Drop incompatible pairs and contradictory duplicates. Update the metric type, dictionary keys, Results selectors and `lib/workspace/metrics.test.ts`. Avoid introducing new provider requests.

**Application window.** Inspect `lib/workspace/templates.ts`, `lib/workspace/applications.ts`, `lib/workspace/measurements.ts`, `lib/repositories/measurements.ts` and `lib/repositories/applications.ts`. The current path can use an action’s first export before the head job. Change the *new* measurement rule and keep old rows interpretable.

- Require a comparable base and head for the same entity. Gate application evidence with `base.observedAt < appliedAt < headJob.created_at`. A missing, invalid or out-of-order time cannot qualify. Check the actual version and action from the stored record, workspace, branch, retraction and metric relevance. Extend repository projections to include version identity. Never invent a missing legacy association.
- Keep a delivery as a receipt. A later verified publication of that version inside the window can qualify independently. A verified application outranks an explicit owner assertion. Label an assertion honestly. Reject merely exported and unrelated events. Keep the existing fact vocabulary. In-window association cannot establish causation.
- Remove unsupported task-to-metric mappings such as a Google post measured by the last customer review date. With no relevant metric, emit no numeric task measurement. For a valid metric with absent observations, return Unknown. For comparable measured changes without eligible application, return Observed.
- Keep existing append-only measurement uniqueness. Add a versioned read rule or append an additive migration only if representation requires it. Do not rewrite old attributions. Keep a legacy label where required.

**Exit.** Run the new native cases plus current report, workspace, processor and owned Neon tests. Reload Results twice. One stored change must appear once. Counters and trend labels agree across the public report, Tasks and Results. An old export plus a new publication must not be discarded merely because the export came first.


---

# Sign-in, claim and assisted access · B03 and B04

## B03 · Preserve the exact destination

**Test contract.** Read `components/auth/sign-in-flow.tsx` and `lib/identity/email-code-client.ts`. The sign-in UI requests an email code and verifies it with the pinned SDK. Adapt `test/e2e/hosted-auth-target.ts` and `e2e/neon-auth/session.spec.ts` to that flow. Use `#sign-in-email` and `#sign-in-code` with the UI's six-digit step. Select the exact localised Google sign-in action. Retain separate link tests only where link-based entry still exists.

Keep the test inbox contract bound to the isolated recipient, purpose, request time and expiration. Test the adapter locally with synthetic values. Cover stale or expired code, resend wait, separate send/verify 429, cancelled Google and return after sign-in. Never persist codes, session state or recipient details in an artifact. Do not start the hosted suite in this local run.

**Branch selection.** A user owning a HK café and opening a Taiwan report must not silently replace the café’s connection. Inspect `lib/oauth/google-connection.ts`, `app/api/oauth/google/claim/start/route.ts` and `app/api/oauth/google/claim/callback/route.ts`. Reuse the existing claim state validation and integrity mechanism.

1. Show selected business, address, market and destination. Carry a server-confirmed eligible destination or an explicit new-workspace choice through the existing protected state. If policy does not permit a new destination, offer assisted setup. No inference from the first accepted owner membership. Keep a single-location paid pilot and route ambiguous multi-location changes to staff.
2. Resolve current user, job, location, market, allowed intent and provider proof again on return. Check expiry and stale selection. The Google-managed listing must match the scanned business. A staff-assigned path must retain its separate proof. A manual listing cannot self-claim.
3. Reuse `lib/workspace/callback-queries.ts` and `lib/repositories/claims.ts`. Verify provider proof outside the transaction. Within one transaction lock and revalidate the destination, attach the job, replace the matching connection and insert the required audit event with the same database executor. Extract the transaction-aware connection method while keeping existing callers. A false attachment or failed audit must roll back creation, assignment and connection changes. Preserve any old connection. Send only fixture notices after commit.
4. Keep the parallel staff and workspace claim path consistent in `lib/workspace/claim.ts` and its route. Repeated callback must return an already-completed safe result or localised recovery without a second mutation. Refuse stale, revoked or wrong-market choices without exposing details of another workspace. Preserve closed self-service claims and the existing role rules.

**Proof.** In an owned DB fixture exercise an empty account, one suitable destination, two owned shops, revoked role, wrong market, stale callback, failed connection replacement and duplicate completion. Assert pre/post counts of workspaces, jobs, locations, active connections and audit events. Verify state after a full reload. A locally passing adapter cannot prove hosted email acceptance.

## B04 · Remove dead ends

| Surface | Existing anchors | Expected owner behaviour |
|---|---|---|
| Public scan | `components/public/scan/step-business.tsx` and the scan wizard hook | One business-name or Maps-link field with manual entry secondary. No hidden winning input. Show “wrong business” after a result appears. Preserve intended report, market and locale. |
| Onboarding | `components/onboarding-page.tsx` and `app/[locale]/owner/onboarding/page.tsx` | Preserve the assisted option for missing place ID, assignment conflicts and disabled ownership proof. Recover late 409/422 in a localised page instead of leaving raw JSON. Use the existing scoped access request only for genuine workspace access. |
| Growth pricing | `components/public-pages.tsx`, `lib/commercial/presentation.ts`, `lib/commercial/availability.ts` and `lib/copy-pricing.ts` | Use a validated server-configured `publicBilling().contactHref[market]` for the right market while checkout is closed. Keep multi-location plans assisted. No invented address or claim that checkout is enabled. |

If a market has no approved contact and no working enquiry route, make a bounded first-party pilot request path. Reuse an existing appropriate intake if available. Otherwise propose `POST /api/pilot-requests` with market, locale, one contact method, consent and a deduplication key. Validate and rate-limit it, use the smallest access-restricted storage needed, document retention and responsible inbox owner, and simulate all follow-up. Acknowledge a request only after persistence. Without an approved intake destination, show an honest unavailable state and mark the market's contact gate blocked. Never route a sales lead through an ownership request.

**Exit.** At 375 px and desktop, test HK and TW, plus an English interface over each market. Confirm form labels, keyboard navigation, interrupted entry and a working next step without actually sending a message. Keep Stripe operations outside this ticket. Rollback returns to assisted-only entry without reopening the ambiguous automatic claim.


---

# Approval, delivery and recovery · B05

**Scenario.** A salon approves v1, the export commits, a quota lookup returns 503, another draft v2 appears and clipboard access is denied. The owner must recover v1, understand what was counted and finish locally without a second charge.

## Keep four facts independent

| Fact | Source of truth | Recovery |
|---|---|---|
| Approved version | Stored approval for the exact immutable version | Edits create a draft. Never transfer approval or receipt to a new version. |
| Counted delivery | Committed server receipt and usage ledger | Reconcile the original intent. A replay with no incremental count does not erase the first count. |
| Device action | Browser result for copy or download initiation | Retry locally without another export. “Download started” is the strongest claim when only a download was triggered. |
| Applied or published | Separate owner assertion or independently verified read-back | Show the evidence level. An approved or copied draft alone says nothing about publication. |

## Contract and changes

1. Preserve `POST /api/versions/[versionId]/export` with `{mode, idempotency_key}`. Inspect the route's post-commit usage read, `lib/workspace/client.ts`, `components/workspace/action-detail/editor-actions.ts` and both Studio and Tasks. Distinguish a refused precondition from network loss, malformed 200 or a possible post-commit 503. Prefer returning an existing confirmed receipt with usage pending if the contract permits. Never report unconfirmed success.
2. Persist one client intent per actor, workspace, version and mode until resolved. On an uncertain reply, read the authorised receipt or replay the same idempotency key using the existing contract. If tab storage is lost, read by scoped version and mode first. Prefer existing server projections. If necessary add an authenticated read-only receipt projection with no new billing table. Never send a fresh mutation on uncertain state. Recheck permissions on reload, clear local sensitive data on sign-out and avoid storing draft bodies in browser storage.
3. Once receipt is known, a local retry uses the exact authorised content. Show a selectable copy fallback and explicit retry from a user gesture. Studio text and task Markdown variants must remain intact. A server notification may say the export is ready. Only the device can report successful copy. Deduplicate usage, notice and follow-up events.
4. In `lib/repositories/workspace-read.ts` select the delivered version ID. Carry it through `DeliveredWorkRow` in `lib/workspace/queries-pages.ts`, `components/workspace/insights-view.tsx` and `lib/workspace/delivery-notices.ts`. Preserve the selected location and `?version=<id>`. In `components/workspace/action-detail/use-action-editor.ts` default to the latest only when no explicit ID was supplied. A stale deep link gets a localised unavailable state. Never display another version as the receipt.
5. Remove the duplicate Home draft count. Reuse the active scoped `openList.counts.awaiting_approval` in the page query and the identical filter in Tasks. Keep draft-ready and changes-requested labels distinct. Generating and closed are outside this count. Check the second page of a long queue. Localise both approval branches in `components/workspace/action-detail/approval-panel.tsx`. Avoid ranking or design changes in this fix.

**Verification.** Begin with two of three used. Assert a committed first delivery reaches three of three even when local copy fails. Two tabs, a replay, a v2 edit and a local retry must leave usage at three. Rejected, unapproved and wrong-role attempts have no effect. Preserve the existing post-approval ledger rule. Keep the new read projection restricted to legitimate version readers. Roll back the UI independently while retaining receipts and avoiding claims of device success.


---

# Reliable return visit · B06 to B08

**Owner promise.** “Remind me monthly” creates a reminder. “Run this check” asks the owner to confirm the current location and consent. A comparison failure can be repaired from stored evidence without charging for a second collection. The existing operational policy prohibits enabling cron in this assignment.

## B06 · One scoped preference and the right inputs

**Trace.** `app/api/workspaces/[workspaceId]/rescan/route.ts` attempts scheduling after admitting a new job, using a previous finished v2 snapshot. `lib/scheduler/create-schedule.ts` requires a done or partial scan and a snapshot place ID. `scan_schedules` currently has a globally unique place key, nullable workspace and no explicit branch ID. `lib/scheduler/next-run.ts` uses UTC and clamps the anniversary to days 1–28.

1. Offer the opt-in on the first eligible paid visit. Add a location-specific settings control with next due date and Pause. When no automated runner is active, use an honest state such as “Next check due…” in the workspace from the stored due time. Do not promise a delivered alert. A manual listing gets an actionable missing-place explanation and any eligible manual path.
2. Reuse an existing compatible settings route if present. Otherwise propose `GET / PUT /api/workspaces/[workspaceId]/rescan-reminder`. Input is location ID, enabled state and an expected revision for updates. Resolve actor, membership, paid plan, location access, authorised owner/manager role and eligible finished scan on the server. Return the operator-visible reason, preference revision, next due time and runner availability. A retry with the same state is idempotent. No provider work.
3. Add only needed preference fields or a scoped preference table referencing a schedule. Keep one accountable operator preference per location and recipient. Pause affects that opt-in. Resolve who is eligible to receive the reminder at execution. Never repoint an existing global place record. Return a neutral conflict on unresolved ownership. Keep uncertain legacy entries dormant for review. Protect a pause from implicit recreation during manual rescan. Digest and marketing settings cannot opt a user into reminders or scans.
4. Preserve existing scheduler arithmetic for legacy rows. For new preferences derive anniversary from the branch’s local date in Asia/Hong_Kong or Asia/Taipei, clamped 1–28. Store a UTC due instant and render it locally. Use a deterministic occurrence from the scheduled instant. Test 00:30 local on the first, month-end, overdue processing and resume. Do not silently shift historical dates.
5. Read the current confirmed branch handle and its revision from the same location scope used for admission. Inspect `app/api/workspaces/[workspaceId]/instagram-handle/route.ts`, `lib/repositories/rescan.ts`, `lib/workspace/rescan.ts` and `lib/scan/start-job.ts`. Distinguish explicitly cleared, never supplied, stale sync and updated. A failed primary sync is a conflict until resolved. Do not inherit a new workspace default across branches or restore a cleared value. Update the new snapshot’s provenance and show where identity changes make prior metrics incomparable. Never modify old inputs.
6. Leave the existing rescan admission endpoint as the only owner collection path. Keep fresh explicit consent and current policy on new work. Reuse the same job on a valid retry before consuming more rate or budget. Preserve the existing distinctions among existing job, new admission, forbidden tier, stale policy, rate limit and paused collection.

## B07 · Bounded dispatch with truthful outcomes

**Files.** `lib/repositories/scheduler.ts`, `lib/scan/notify-due-schedules.ts`, `lib/workspace/notify.ts`, `lib/scan/dispatch-process.ts` and `app/api/cron/dispatch/route.ts`. Follow `docs/operations/maintenance-activation.md`. The shared dispatch route also handles reclamation, website, completion and mail. Simulate every dependency. Never point a test at a hosted origin.

| Durable record | Minimal proposed contents and invariant |
|---|---|
| Occurrence | Schedule, scheduled UTC instant, workspace, location, outcome and attempt metadata. Unique on schedule plus scheduled instant. A retry always uses the original due instant. |
| Recipient result | Occurrence, permitted user and outcome. Unique per occurrence and user. Reuse the existing deterministic notification approach where its semantics match. |
| Tick summary | Deployment or fixture identifier, start, finish, step outcomes, retained backlog, oldest due age and safe error class. No message bodies or provider payloads. Unknown is distinct from zero. |

- Add the next compatible Neon migration only for missing invariants. Recheck entitlements and location membership before delivery and recovery. A zero-insert result with no recipients is a skip. A known duplicate is already delivered. A caught insert error is retryable. Count actual new notices.
- Read due rows in deterministic order by due time then ID with a bounded limit and row locking using `SKIP LOCKED`. Check the shared deadline before claiming another small page. Commit each bounded unit. Do not roll back committed pages because a later budget check throws. Persist occurrence and advance atomically with the result or a durable retry record. A failed occurrence remains discoverable even after the schedule advances.
- Coalesce missed periods to one actionable current reminder. Record skipped periods and next due. A paid reminder creates zero provider jobs. An unauthorised request stops before database or provider work. Keep existing bounds for other steps, including the 55-second work budget and five-second reserve.
- Classify missing origin as configuration failure, capacity 503 as deferred, transport timeout as ambiguous and completed work by actual persisted outcome. The dispatch call's ten-second timeout is shorter than the process route's execution window. Inspect job lease, terminal state, attempt and cost before considering any retry. A still-running job is never resubmitted to cure an unclear response. Return per-step status even if transport succeeded.
- Keep `vercel.json` untouched. Use a fake clock and injected observer to test three healthy ticks, missed two, missed three and stale observer. No real alerts.

## B08 · Repair a comparison without replaying the work

**Fail first.** Insert owned job A, at least 13 newer anonymous or other-workspace jobs at the same place and owned head C. Exercise `lib/scan/execution-store.ts`. The old query limits by place before checking scope, so it can lose A.

- For an owned head, scope successful done/partial earlier candidates to the same verified workspace, location and place **before** ordering and limiting. Resolve the scope using the authoritative job relations. Break ties deterministically. Preserve the separate anonymous flow and downstream ownership guard. Do not weaken the pinned `select-pair.ts` or skip incompatible intervening observations merely to manufacture a trend.
- Distinguish first scan, no place, baseline pending, incompatible, pending diff, failed and ready in the Results projection. In `lib/repositories/snapshots.ts` and `lib/workspace/snapshots.ts` reuse the guarded snapshot upsert and persisted-only rebuild. Preserve observation time, confirmed website checks and prior evidence.
- Give late comparison repair its own durable pending marker or bounded cursor if the current completion ledger cannot express it. Idempotently recompute only the missing diff, snapshot link and eligible measurement. Re-read in Results. Never rerun the entire `lib/workspace/post-process.ts` hook, collector, model, notice fan-out or mail. Do not re-open a settled usage event. Keep incompatible and unknown cases legible in `lib/workspace/queries-pages.ts`.

**Exit.** Two workers, a dropped response, a failed second batch, an inactive recipient and a late diff must leave one prompt per eligible recipient, no unattended job, one original owner job and one valid comparison. Disable optional display or repair workers independently on rollback. Preserve due and pending rows.


---

# One managed Google review · B09 and B10

**First marketable execution feature.** An authorised owner selects a review, confirms a single plain answer and decides separately whether to send it. The pilot uses simulated Google reads and writes only. Direct publication, paid inference and live provider access remain disabled.

## B09 · Bind the review before drafting

| Step | Interface or module | Required change |
|---|---|---|
| Pick | Proposed `GET /api/actions/[actionId]/review-targets` and `lib/oauth/google-reviews.ts` | Existing version-based selection is too late. Check action, scoped operator, entitlement, active managed listing, connection and required scope. Return transient permitted display content with a server-issued opaque selection reference. Include actual source review revision separately from reply revision. Fail closed on missing or mismatched name. |
| Draft | `lib/workspace/runs.ts`, `lib/workspace/evidence-inputs.ts`, `lib/agents/agents/review-reply.ts`, `lib/agents/draft-grounding.ts` | Keep the review-response template. Use a server-derived single mode. Never infer identity from excerpt, order, newest review, pasted metadata or text length. A stale choice must not broaden the selection. Keep legacy numbered lists available for manual export only. |
| Persist | `lib/repositories/artifacts.ts`, `lib/workspace/versions.ts`, `lib/workspace/offer-binding.ts` | Record the permitted binding and exact version atomically for initial run, agent finish, edits and any supported assistant redemption. Preserve active base and target across a long run. Reject a late result for an older selection. Unsupported paths must be export-only. |
| Confirm | `app/api/versions/[versionId]/approve/route.ts` and owner UI | Show branch, selected review and exact answer together. Verify the current selection, source revision, active connection, fact revision, approval rights and version on the server. A new answer or changed target requires a new draft. Approval alone causes zero sends. |

**Proposed additive data contract.** Prefer one immutable binding per output version. Store validated workspace and location IDs, a stable logical connection ID plus generation, an opaque permitted target reference, review update marker, mode, confirmed-facts revision, validity limit and origin. Foreign keys and transaction checks must tie the version to the same action and branch. Store the pending selection under the server-owned run or reference. Use the same transaction as version creation. Preserve cost records for an attempted run even if the version cannot be accepted. Do not infer target bindings for past rows.

Keep provider content and reviewer identity out of durable audit events, generated logs, tracking, external models and reusable business facts. Use transient synthetic fixtures. An approved provider processing and retention design is required before replacing them with real reviews. If a permissible stable revision is unavailable, use manual copy. Keep a single open action per template and branch. Never silently repurpose an approved set.

**Draft quality.** The answer has no numbering, quote prefix, internal placeholder or invented refund, visit or service failure. A rating alone justifies thanks. Use owner-confirmed facts for next steps and request missing facts. Offer an owner-written response. Validate trimmed nonempty body and the repository limit of 4,096 UTF-8 bytes on both entry paths. The server-side binding and mode are mandatory even if a batch fits this limit.

## B10 · One effect, then evidence

Keep the existing `POST /api/versions/[versionId]/publish` and `POST /api/deliveries/[deliveryId]/reconcile` contracts. The latter performs provider reads only. Inspect `lib/publishing/eligibility.ts`, `preselect.ts`, `connection.ts`, `run-publish.ts`, `reconcile.ts`, the publish route and guard, `lib/repositories/publishing.ts` and `components/workspace/gbp-publish-card.tsx`.

1. Resolve the approved body and bound target on the server. Validate `reviewName` against that exact target, `confirmVersionNo` and `idempotencyKey`. A reused key with different intent is a conflict. Recheck binding, permissions, latest eligible revision, approval and target under the existing SQL begin transition. Preserve active version and target uniqueness, including the shared IG transitions. Review the latest effective begin/finish SQL. Add a migration instead of altering prior numbered files.
2. Persist one intent, then release locks before I/O. Pin the original logical connection through pre-read, simulated PUT, read-back and recovery. Token refresh is allowed only for the same connection. A substituted workspace connection cannot take over. A provider read cannot eliminate an edit racing the subsequent write. Label residual concurrency risk before real rollout.
3. Verify the original review and source revision immediately before sending. If already answered, do not overwrite. An identical pre-existing response before the first attempt means “already present” with no new write or publication charge. A differing answer is a conflict. A pre-existing answer and a match following an ambiguous attempt have different histories.
4. Issue one simulated write per confirmed intent. A provider-confirmed refusal can terminate that attempt. Timeouts, inconclusive errors, receipt-save failures and lost responses retain the pending intent. Instrument the stub to count all operations, including automatic token-refresh paths. Never repeat a possibly applied write.
5. Settle only after an exact original-target and body match. One atomic terminal transition records the channel receipt, once-only usage and notification. Copy before publish uses the same first-delivery allowance, while the separate publication receipt still matters. A matching retry has zero incremental effects.
6. Preserve the current 60-second check cooldown and read-only path when writes are off. One empty read, stale account, inconclusive 404 or mismatch after a possible send leaves the outcome unresolved. Offer bounded status checks and an explicit human review state. Keep the in-flight fence intact. The recovery path never writes to Google or automatically resubmits.

| Simulated response sequence | Final display | New simulated sends | Incremental usage |
|---|---|---:|---:|
| Pre-read already answered, same body | Already present | 0 | 0 |
| Empty → write → exact match, first delivery | Reply verified | 1 | 1 |
| Same path after a counted copy | Reply verified | 1 | 0 |
| Lost write response → empty GET | Checking status | 1 | 0 until verified |
| Same pending intent → eventual exact match | Reply verified | 0 additional | At most 1 total |
| Source changed or connection replaced before send | Review again or reconnect | 0 | 0 |

**Verification.** Extend eligibility, preselection, run, reconciliation, route and `test/integration/neon-publish-reply.integration.test.ts` coverage. Exercise two tabs, concurrent status checks, changed stars, expired binding, failed commit, wrong role and disconnected original account. A disabled card retains copy and an honest status. Rollback closes writes and leaves read-back available. No deletion of a real response is a test cleanup step.


---

# Mobile owner states and proposed copy

Use the current Kinnso components and tokens. One primary action per state. Keep the business name and branch visible at every point where a decision changes data. Use dark ink on orange, system fonts, and current light/dark owner modes. Preserve the five existing destinations. Show provenance on demand. No extra dashboard, wizard or marketing overlay.

## Public pages and reports

| State | English | 香港書面中文 | 台灣繁體中文 |
|---|---|---|---|
| Search | Business name or Google Maps link | 商戶名稱或 Google 地圖連結 | 店家名稱或 Google 地圖連結 |
| Confirm | Is this the right branch? | 請確認這是否正確的分店。 | 請確認這是不是正確的據點。 |
| Manual fallback | I can’t find my business | 找不到我的商戶 | 找不到我的店家 |
| Assisted access | Request help with verification | 申請協助核實商戶 | 申請協助驗證店家 |
| Growth, if routed | Ask about the Growth plan | 查詢增長方案 | 洽詢成長方案 |
| Missing evidence | We couldn’t check Highlights. No deduction was made. | 未能查核 Instagram 精選動態，此項不扣分。 | 無法查看 Instagram 精選動態，這項不扣分。 |

## Owner workspace

| State | English | 香港廣東話 | 台灣繁體中文 |
|---|---|---|---|
| Approval | Approve this version | 確認呢個版本 | 確認這個版本 |
| Approval helper | You choose when to publish. | 幾時發佈由你決定。 | 發布時間由你決定。 |
| Receipt uncertain | Checking whether the export was recorded… | 查緊今次匯出有冇記錄… | 正在確認這次匯出是否已記錄… |
| Copy denied after a counted export | Export counted. Copy again at no extra cost. | 今次匯出已計咗一次。再複製唔會扣多次。 | 這次匯出已計入用量。再次複製不會重複計次。 |
| Local retry | Copy again | 再複製 | 再次複製 |
| Missing version | This version is unavailable. | 暫時開唔到呢個版本。 | 目前無法開啟這個版本。 |
| Due, runner inactive | Next check due on {date} | 下次檢查日期係 {date} | 下次檢查日期為 {date} |
| Active reminder option | Remind me monthly | 每個月提我一次 | 每月提醒我 |
| Consent | Check this branch now | 而家檢查呢間分店 | 立即檢查這個據點 |
| Stored scans awaiting comparison | We have both checks. The comparison is pending. | 兩次檢查都有記錄，等緊比較結果。 | 兩次檢查都已記錄，正在等候比較結果。 |
| Unknown booking figure | Booking data unavailable | 暫時冇預約數據 | 目前沒有預約資料 |
| Explicit channel action | Publish this reply to Google | 將呢個回覆發佈到 Google | 將這則回覆發布到 Google |
| Uncertain provider result | Checking Google. Please don’t send again. | 查緊 Google 嘅結果，暫時唔好再發。 | 正在確認 Google 的回覆狀態，請勿重複傳送。 |
| Read-only recovery | Check status | 睇下最新狀態 | 查看狀態 |
| Provider match | Reply verified on Google | 已經喺 Google 核實咗呢個回覆。 | 已在 Google 確認這則回覆。 |

Use existing localisation helpers and dictionaries. Select copy from committed data. Do not show “counted” on an uncertain receipt or “verified” for a pre-existing answer. Replace {date} with a locally formatted due date. Where automated reminders are inactive, describe a saved due date and give a manual check action. Avoid promising a notification the system cannot send.

## Acceptance viewport matrix

- Run 375 px wide and desktop at minimum in en, zh-HK and zh-TW. Include a 320 px smoke check and 200% zoom. Check long Traditional Chinese business names, multiple branches and the native keyboard. No clipped controls, overlay-covered confirmation, body-level horizontal scroll or duplicate primary actions.
- Verify keyboard order, focus after each error and a readable live status for pending or completed tasks. Do not rely on colour alone. Use fixture screenshots with no personal records.
- HK fixture uses HKD and a simulated WhatsApp link. Taiwan fixture uses TWD and a simulated LINE link. Switch both to English and retain currency, selected location and contact channel. In tests, intercept all outbound navigations locally.


---

# Decisions beyond the local implementation

The default run may prepare fixtures, draft runbooks and record blockers. **None of these external gates is approved by this pack.** Verify against the final candidate, record actual evidence and leave all unrelated capabilities closed. Do not mark a real customer outcome from a synthetic test.

| ID | Accountable role | Evidence required before expanding scope | Safe position until proved |
|---|---|---|---|
| V01 | Upstream maintainer and product engineer | An approved supplier revision for typed signal states, compatible contracts and scoring version, updated vendor manifests, package regressions, confirmed empty versus failed IG evidence and no spurious trust penalty | Omit uncertain signals. No manual vendor patch. |
| H01 | Release owner and identity engineer | Explicitly selected nonproduction origin, project, branch, deployment ID, corresponding SHA, Auth callbacks, isolated mailbox, test accounts, journal checksums, restricted runtime role, successful recovery exercise | Keep self-service activation closed. Local OTP tests only. |
| H02 | Product owner and QA | On the H01 candidate, complete both merchant journeys, role restrictions, interruption and recovery. Verify branch identity, exact delivered version, usage and comparable evidence after reload. Record blocked services rather than substituting production. | Continue assisted operation only within existing scope. |
| H03 | Operations owner and release owner | Explicit DEC-10 change, T-19 readiness, approved budget, single executor proof, named alert operator and destination, isolated drill and separate production decision | No scheduler configuration change. Display the next due date manually. |
| H04 | Channel owner and consenting merchant | Provider project eligibility, allowed processing, least required scope, retention and removal policy, correct managed business, exact approved text and separate consent for a specific external reply. Verify final read-back and usage. | No real reply or customer data. Offer copy. Keep reconciliation reads available under existing permissions. |
| H05 | Commercial owner and release engineer | Approved market contact, single-location entitlement, separate authorised Stripe test-mode lifecycle, duplicate events, cancellation, payment failure and entitlement changes. Confirm HK and TW price/currency independently. | Keep checkout closed and Multi assisted. |

## Evidence sequence for a future operator

1. **Pin the target.** Resolve the actual serving deployment to a source revision and approved nonproduction environment. Compare migration names and checksums with the final checkout, including new files. Separate migration owner and runtime roles. Use the existing readiness command only on the specifically approved target. Record nonsecret identifiers. Fixture-only jobs never target production.
2. **Prove access and restore.** Follow the updated hosted Auth runbook with dedicated synthetic accounts. Use the exact OTP path and Google proof separately. Verify resend/expiry, sign-out, revocation, return to the intended shop, declined claim and failed connection save. Demonstrate restore to a separately disposable target and verify versions, memberships and audit continuity. Keep personal inputs, cookies and browser state out of evidence.
3. **Prove the full journey.** Confirm the approved version and receipt after refresh. Show no double count after a repeat operation. Record coverage, job ID alias and comparison timestamps. An environment that cannot supply approved evidence leaves that part open. Never label fixture scans as live.
4. **Decide maintenance separately.** Consult `docs/operations/maintenance-activation.md`. The proposed authenticated GET on `/api/cron/dispatch` every five minutes is a candidate after DEC-10 changes. Capture a three-tick isolated drill, missed two and three ticks plus measured tolerance, actual observer delivery and stale-observer detection. Inspect deferred work and oldest due. Confirm zero unintended spend, mail, channel writes and duplicate jobs. Only then seek a separate production decision. No production tick is part of this pack.
5. **Decide publication separately.** Use the API and policy references linked in Section 4 of the audit and recheck their current terms before the pilot. Keep provider content out of models unless specifically permitted. A merchant authorises one selected business response. No automated retry after an ambiguous result. Do not erase a real reply to clean up a test.
6. **Rollback with evidence.** Preserve the previous compatible build and configuration. Stop new work on the affected surface, keep read-only status and pending ledgers, and reconcile uncertain outcomes before any replay. Verify the old build works with the additive schema. Rollback is not permission to reverse an external effect.

Record per decision the owner role, target, evidence, unresolved risk, decision time and next condition in a private release record. Leave the decision pending if the owner has not acted. The local results checker deliberately cannot sign off an external decision.


---

# Verification runbook

## 1. Establish the working baseline

Open a trusted checkout of `YNWAforever/smeassistant`. Preserve local and untracked work. Inspect the current branch, HEAD and diff summary. Record a safe repository identity without printing credential-bearing remote URLs. Check for applicable nested instructions. Verify free resources and no conflicting builds. Keep this pack outside the checkout.

From the **pack root**, using Node 24 and the actual local checkout path, run the following. The final two commands load matching source blobs and use only synthetic data. Skip them for changed inputs. Exit zero on these historical probes means a baseline was reproduced, including defects. Do not edit their pins or run them as corrected tests.

```text
node qa/verify.mjs
node audit/ig-probe.mjs /path/to/smeassistant
node audit/owner-probe.mjs /path/to/smeassistant
```

Read `qa/acceptance.csv` first. Port selected scenarios to native Vitest, owned PostgreSQL and Playwright tests in the repository. Run focused red tests before coding. Verify the failure is the intended behaviour, then rerun the same tests on the fix. Keep control cases. Every touched UI decision must work after a fresh reload and a locale switch.

## 2. Local isolation and repository gates

Use the current `.nvmrc`, packageManager and CI workflow. Baseline versions are Node 24 and pnpm 9.12.0. Use frozen dependencies when needed. Define `VITEST_MAX_WORKERS=1`, `SCAN_SOURCES=fixture` and `NEON_INTEGRATION=1` in an isolated test process as appropriate to each gate. Confirm a nonproduction runtime. The application deliberately falls back to live collection on production if fixture mode is requested. Do not assume a flag alone proves isolation.

Start without ambient database or provider credentials. Verify the actual fixture owner, random identity, database, mapped port, lifecycle, application origin and stubbed services. Only the repository's labelled disposable PostgreSQL 16 setup is in scope. Precheck local Docker, the required image and Chromium. Sandbox or service restrictions must not lead to use of a shared database. If a prerequisite is missing, record the precise affected check and continue the others. Clean up only fixtures created for this run through their own harness. No real contact, login, payment or provider is necessary.

From the **checkout root**, run heavy commands one at a time against the final diff. First reconcile the commands against the current CI workflow. Run `corepack pnpm db:types` after schema edits and inspect generated changes. Verify migrations, permissions, concurrent claims, rollback and replay on disposable databases.

```text
corepack pnpm install --frozen-lockfile
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm test:secret-boundary
corepack pnpm test:no-supabase
corepack pnpm test:no-self-service-claim
corepack pnpm db:verify
corepack pnpm test:integration
corepack pnpm build
corepack pnpm test:js-budget
corepack pnpm e2e:conversation
corepack pnpm e2e
corepack pnpm e2e:acceptance
```

The enabled Kinnso job is separate. Use its fixture environment with both `CONVERSATION_HOME_ENABLED=true` and `CONVERSATION_STUDIO_ENABLED=true` and set `PLAYWRIGHT_JSON_OUTPUT_NAME=test-results/kinnso-results.json` for the following isolated command. Check the report exists and is from the current run. Do not use an old file.

```text
corepack pnpm exec playwright test --config playwright.acceptance.config.ts e2e/acceptance/conversation-studio.spec.ts e2e/acceptance/contextual-assistant.spec.ts e2e/acceptance/studio-campaign.spec.ts --forbid-only --reporter=line,json
node scripts/check-kinnso-acceptance.mjs test-results/kinnso-results.json
```

Record selected tests, counts, skips, exit status and evidence location. A missing browser, unavailable fixture or skipped acceptance file is not a pass. Hosted `neon:readiness`, `e2e:neon-auth`, `e2e:live` and any actual dispatch endpoint remain outside this run. Do not run a destructive migration or change provider settings.

## 3. Two end-to-end fixtures

**A · HK café.** Search by a synthetic Maps identity, inspect the branch, interrupt sign-in, resume and verify the owner proof using a stub. Show an IG subrequest failure alongside a measured Maps result. Confirm no false Highlights task. Use another grounded task, edit v1 into v2, approve v2, simulate a committed export with a lost response and deny clipboard access. Recover v2. Usage moves from 2/3 to 3/3 once. Reload the receipt after creating v3. In a separately provisioned paid fixture, opt into a reminder, confirm no job from the due event, consent once, compare against the right owned baseline and recover a missing diff from storage.

**B · Taiwan salon.** Use a distinct branch with the same owner and a separate single-branch manager. A Taiwan report must never replace the HK connection. Switch zh-TW → en and retain TWD and the simulated LINE contact. Correct the Taiwan handle, then recheck after fresh consent. A stale input must not reappear. In a fixture-only enabled pilot, select one of two same-text reviews, approve one answer, copy it and simulate a lost publish response. The first read is inconclusive, the second confirms the same target. One simulated PUT and one first delivery total. A viewer and a revoked manager cannot proceed. The HK records remain unchanged.

## 4. Record and verify the handoff

Copy `qa/results.template.json` to a writable scratch file outside the repository, for example `results.json` at the extracted pack root. Keep one row per case ID. In each attempted case fill its tested revision or diff identifier, observed result and evidence reference. Use a neutral path to a local test trace or the exact command and test name. A blocked case records the blocker and safe next step. Redact identifiers and never include merchant content. The global gate rows capture final toolchain checks. After any further edits, rerun impacted cases and update their tested revision. Keep the final diff identifier consistent across the claimed local sign-off.

```text
node qa/verify.mjs results.json
node qa/verify.mjs results.json --require-local
```

Default mode checks pack structure, linkage and evidence completeness for claimed results. Strict mode also requires all local scenarios and local gates verified against the recorded candidate. It deliberately fails on the blank template. Both modes reject a claimed external pass. Real release decisions require separate evidence. A successful check validates the record format only. A reviewer must still inspect test outputs and code. Use the final response outline in `qa/CHECKPOINT.md`.
