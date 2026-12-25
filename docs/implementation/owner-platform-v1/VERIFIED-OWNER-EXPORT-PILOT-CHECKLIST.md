# Verified-owner export pilot — hosted acceptance checklist

**Status: not run. Hosted evidence: none.** Prepared 2026-12-25 (UTC). This is a
runbook and evidence template, not an authorization, a release approval or a
hosted result. No hosted mutation was performed while preparing it.

It applies to the prelaunch-remediation candidate, including migration
`0034` for Studio durability and `0035` for report-summary accounting.
Freeze a commit and build an approved
target first; do not use an older preview, the production alias or a local
fixture as a substitute.

## 1. Scope and pass rule

**In scope:** two independent verified owners, one Hong Kong workspace and one
Taiwan workspace; sign-in to the correct workspace; owner membership and
onboarding integrity; approval of one exact draft version; first download;
repeat export without a second count; fresh approval after an edit; the Lite
allowance boundary; out-of-scope access denials; and an application rollback
rehearsed before the first owner session.

**Out of scope; keep off for this pilot:** paid checkout or billing actions,
Google Business Profile or Instagram direct publishing, Instagram insights or
OAuth, live scans, and model generation. Use a prepared draft with harmless
pilot text; manual editing and export must work without a model call. Email and
self-service claim remain governed by their own decisions. If an approved
ownership-verification path uses Google claim, record that separately; do not
enable a claim flag merely to run this checklist.

**Pass rule:** every mandatory row below is `passed` for both markets, every
required denial is enforced server-side with no new delivery or usage, the
rollback rehearsal passed, and no paid, publish or insights side effect exists.
Use only `passed`, `failed`, `blocked` or `not run`. A local or CI pass is not a
hosted pass. Any failed critical or denial row stops the run and fails the
pilot; do not retry until a green result is obtained.

There is no separate "verified owner" database switch. For this pilot, a
verified owner means an accepted `owner` membership prepared through the
approved ownership-verification procedure, or the same membership produced by
that approved claim path. Record who verified what and where the approval is
kept; an accepted owner row alone does not prove identity verification.

## 2. Authorization and freeze record

Complete this record before touching the target. A blank row is **blocked**.
Record opaque IDs, UTC times and roles only; keep personal details and all
secret values in the approved access-controlled register, not in this file or a
ticket comment.

| Item | Value to record | Status |
|---|---|---|
| Run ID and UTC window | Pilot run ID, start/end window | not run |
| Candidate | Full commit SHA, branch/tag, clean-tree confirmation, CI run URL for that SHA | not run |
| Deployment | Vercel project, deployment ID, immutable URL, origin, runtime/Node version, target environment | not run |
| Target isolation | Neon project/branch/database IDs and Auth target; confirmation that this is an approved pilot target with no production customer data | not run |
| Schema | `neon:readiness` output; last journal ordinal/name/checksum prefix | not run |
| Access | Vercel Deployment Protection state; approved pilot identities; no public link | not run |
| Roles | Pilot release owner and backup, support/triage owner, rollback operator, DB/migration operator; approvals live in the access-controlled register | not run |
| Authorizations | Decision/ticket references for target, data, spend and any flag change (see `BUSINESS-AND-HOSTED-DECISIONS.md`) | not run |
| Owners | O-HK and O-TW opaque labels, verification method, verifier and verification date; no email addresses | not run |
| Workspaces | HK and TW workspace, location, target action and initial draft version IDs; test identities for viewer and scoped manager; no names or slugs in retained evidence | not run |
| Allowance baseline | UTC time, workspace-local period, `tier`, baseline `approved_deliveries` and `allowance` | not run |
| Spend | Expected spend: zero model, scan, app-mail, publish and payment calls; any approved exception and cap | not run |
| Rollback target | Previous known-good deployment ID/SHA, who can move the alias, how pilot access is disabled | not run |

## 3. Preflight gates

All SQL in this document is read-only. Run each block inside
`BEGIN TRANSACTION READ ONLY;` using the target's approved read-only/migrator
role, then `ROLLBACK;`. Do not change grants, roles or schema to make a query
work. Do not select report or draft bodies for evidence; record IDs, hashes,
counts and timestamps only.

### 3.1 Candidate, target and schema

- [ ] **P1 — Frozen candidate.** The exact commit passed its required CI gates
  (typecheck, lint, unit/integration/acceptance tests, build and secret checks
  as configured for that SHA). Record the CI run. A dirty worktree or an older
  preview is not a candidate.
- [ ] **P2 — Isolated target.** The deployment URL, Vercel project and target
  Neon/Auth IDs match the authorization. Production alias and production
  customer data are not used unless a separate explicit production-pilot
  authorization records that decision. With Deployment Protection on, an
  unauthenticated request is stopped before app data is reachable.
- [ ] **P3 — Readiness.** Run `corepack pnpm neon:readiness` in the approved
  read-only operator process against the target. Pass only with
  `status: "ready"` and `category: "ready"`, and a target host/database that
  match the authorization. Readiness does not prove the deployment's runtime
  binding; record the deployment environment separately.
- [ ] **P4 — Migration journal and catalog.** The journal is contiguous and
  matches the frozen files. The candidate including L6 expects rows 1–35,
  ending with `0035_report_summary_runs.sql` and the checksum prefix computed
  from that frozen file. Record the last row; never paste a copied checksum
  from an old candidate. Confirm `docs/operations/check-missing-columns.sql`
  returns zero missing columns.
- [ ] **P5 — Single-primary invariant.** The following query returns no rows
  (after `0034` has applied; it is also the repair invariant):

  ```sql
  SELECT workspace_id, count(*) AS primary_count
  FROM public.locations
  WHERE is_primary
  GROUP BY workspace_id
  HAVING count(*) > 1;
  ```

  Example read-only journal query:

  ```sql
  SELECT ordinal, name, left(checksum, 12) AS checksum_prefix
  FROM neon_migrations.journal
  ORDER BY ordinal;
  ```

### 3.2 Feature flags and spend controls

Check names and non-secret switch states in the deployment's environment; never
copy secret values. A flag change is a deployment change: redeploy and record
the new deployment ID before starting.

| Variable | Required state for this pilot | Result |
|---|---|---|
| `COMMERCIAL_CONTRACT_APPROVED` | Absent or not the active contract; checkout is not offered and pilot workspaces remain `lite` with no Stripe IDs | not run |
| `GBP_REPLY_PUBLISH_ENABLED` | Not exactly `true` | not run |
| `INSTAGRAM_PUBLISH_ENABLED` | Not exactly `true` | not run |
| `INSTAGRAM_INSIGHTS_ENABLED` | Not exactly `true` | not run |
| `INSTAGRAM_OAUTH_ENABLED` | Not exactly `true` | not run |
| `WORKSPACE_CLAIM_VIA_OAUTH_ENABLED` | Unchanged; on only if the separately approved verification path requires it | not run |
| `OWNER_SELF_SERVICE_CLAIM` | Must remain absent | not run |
| `CONVERSATION_STUDIO_ENABLED`, `CONVERSATION_HOME_ENABLED`, `OFFER_PROMOTIONS_ENABLED` | Off for the baseline Tasks/Action journey; record any approved campaign-specific exception separately | not run |
| `AI_DRAFTS_PAUSED` | Exactly `true`; leave unset only if no model call is triggered and that zero-call exception is recorded | not run |
| `SCANS_PAUSED` | Exactly `true`; leave unset only if no scan is started or queued during the run and the exception is recorded | not run |
| `MAIL_PAUSED` | Exactly `true`; leave unset only if no app-mail path is exercised and the exception is recorded; sign-in mail is outside this flag | not run |
| Spend exception | Record any approved provider/model budget and ceiling; default is zero | not run |

Expected UI checks from these states: no Publish to Google, Publish to
Instagram or Instagram insights control appears in either pilot workspace.
Reading and exporting existing drafts remain available while AI generation is
paused.

### 3.3 Prepared data and named queries

- [ ] **P6 — Two fresh workspaces.** Prepare one internal test workspace per
  market. Use two distinct owner `user_id`s (O-HK and O-TW); each is the sole
  accepted owner of their market's workspace and is not a member of the other
  market's workspace. Provide one primary location, one prepared **non-offer**
  `review-response` action on that location and one unapproved draft version
  (`v1`). Keep `offer_id` and `alt_text` null so the downloaded file is exactly
  the version body. Use harmless text, harmless pilot `ig_handle` and
  `website_url` values, and unique markers `PILOT-<run>-HK-01` and
  `PILOT-<run>-TW-01`; later versions use `-02`, `-03`, `-04`. Never put a
  real business handle, URL or customer content in these test rows. Both
  workspaces must have an approved ownership-verification
  record and an attached scan job for the verified business; record the opaque
  job ID and the verification reference. Complete any pending onboarding
  before taking the P8 baseline. Do not use real customer data.
- [ ] **P7 — Denial fixtures.** For one market workspace, prepare a second
  location and an accepted manager whose `location_scope` contains only that
  other location. Prepare an accepted viewer on the same workspace and an
  unrelated approved test identity that is a member of neither workspace.
  Record the membership IDs and scopes; do not use an owner for a removal test.
- [ ] **P8 — Baseline.** Record `tier = lite`, no Stripe customer/subscription,
  `approved_deliveries = 0`, no delivery rows and no publish/insights/checkout/
  tier-event rows. Do not reset usage or delete rows to manufacture this
  baseline; use fresh test workspaces. Record the workspace-local period and
  ensure the run stays in that period.

Run these named read-only queries and record their JSON-safe results. Replace
angle-bracket values with UUIDs.

```sql
-- Q1: owner membership and verification binding
SELECT workspace_id, user_id, role, accepted_at, location_scope
FROM public.workspace_members
WHERE workspace_id = '<workspace_id>'::uuid
  AND role = 'owner';
```

```sql
-- Q2: locations and the single-primary invariant
SELECT id, is_primary, ig_handle, website_url
FROM public.locations
WHERE workspace_id = '<workspace_id>'::uuid
ORDER BY created_at, id;
```

```sql
-- Q3: one action version, its state and body hash (never select body for evidence)
SELECT a.id AS action_id, a.template_key, a.offer_id, a.location_id,
       v.id AS version_id, v.version_no, v.approval_state, v.approved_by,
       v.approved_at, v.delivery_state, v.first_exported_at, v.first_published_at,
       (v.alt_text IS NULL) AS alt_text_is_null,
       encode(sha256(convert_to(v.body, 'UTF8')), 'hex') AS body_sha256
FROM public.actions a
JOIN public.output_versions v
  ON v.action_id = a.id AND v.workspace_id = a.workspace_id
WHERE a.workspace_id = '<workspace_id>'::uuid
  AND v.id = '<version_id>'::uuid;
```

```sql
-- Q4: current-period usage (a missing row means zero counted deliveries so far)
SELECT w.id AS workspace_id, w.market, w.timezone, w.tier, w.is_internal,
       to_char(now() AT TIME ZONE coalesce(w.timezone, 'Asia/Hong_Kong'), 'YYYY-MM') AS period,
       coalesce(u.approved_deliveries, 0)::int AS approved_deliveries,
       u.allowance
FROM public.workspaces w
LEFT JOIN public.workspace_usage u
  ON u.workspace_id = w.id
 AND u.period = to_char(now() AT TIME ZONE coalesce(w.timezone, 'Asia/Hong_Kong'), 'YYYY-MM')
WHERE w.id = '<workspace_id>'::uuid;
```

```sql
-- Q5: delivery rows grouped by version
SELECT d.version_id,
       count(*)::int AS delivery_rows,
       count(*) FILTER (WHERE d.counted)::int AS counted_rows,
       string_agg(DISTINCT d.mode, ',') AS modes,
       string_agg(DISTINCT d.state, ',') AS states
FROM public.deliveries d
WHERE d.workspace_id = '<workspace_id>'::uuid
GROUP BY d.version_id
ORDER BY d.version_id;
```

```sql
-- Q6: side-effect gate (all count columns must be zero)
SELECT w.tier, w.stripe_customer_id, w.stripe_subscription_id,
  (SELECT count(*)::int FROM public.deliveries d
    WHERE d.workspace_id = w.id AND d.mode = 'publish') AS publish_deliveries,
  (SELECT count(*)::int FROM public.output_versions v
    WHERE v.workspace_id = w.id AND v.first_published_at IS NOT NULL) AS published_versions,
  (SELECT count(*)::int FROM public.instagram_insights i
    WHERE i.workspace_id = w.id) AS insight_rows,
  (SELECT count(*)::int FROM public.workspace_billing_checkouts b
    WHERE b.workspace_id = w.id) AS checkout_rows,
  (SELECT count(*)::int FROM public.workspace_tier_events e
    WHERE e.workspace_id = w.id) AS tier_event_rows
FROM public.workspaces w
WHERE w.id = '<workspace_id>'::uuid;
```

```sql
-- Q7: approval and delivery audit events (no decision comments or body text)
SELECT event, actor_id, entity_type, entity_id,
       payload->>'version_id' AS payload_version_id,
       payload->>'counted' AS counted
FROM public.audit_events
WHERE workspace_id = '<workspace_id>'::uuid
  AND event IN ('version.approved', 'delivery.exported', 'delivery.copied')
ORDER BY created_at, id;
```

For the baseline, Q1 returns one accepted owner for each market; Q2 has one
`is_primary = true`; Q3 has `template_key = 'review-response'`,
`offer_id IS NULL`, `alt_text_is_null = true`, an unapproved state and a
body hash; Q4 has `approved_deliveries = 0`; Q5 has no row for the new version;
and Q6 has zero counts plus `tier = lite` and null Stripe IDs.
Q4's usage row may not exist before the first export; that still means zero
counted deliveries, and the first export's response must report allowance 3.

## 4. Rollback

### 4.1 Rehearse before the first owner session

- [ ] **R1 — Application rollback rehearsal.** With the pilot release owner's
  authorization, record candidate deployment **C**, previous known-good
  deployment **P** (its commit SHA too), alias control and baseline counts for
  one test workspace. Promote **P** on the pilot alias, confirm the alias
  resolves to **P** (deployment lookup, not page appearance alone), load the
  approved sign-in page and one existing test workspace, then restore **C** and
  confirm the alias resolves to **C**. Record both timestamps and deployment
  IDs. Confirm Q5/Q6 counts and approval/version rows did not change. If the
  alias cannot be moved and restored, or the previous build cannot load the
  target, mark blocked and do not start an owner journey.
- [ ] **R2 — Rollback target valid.** The previous deployment **P** is still
  available in Vercel, and the rollback operator and backup are named. **0034
  and 0035 stay applied during an application rollback.** `0034` adds
  columns/indexes and de-duplicates primary-location flags without deleting
  rows. Do not drop the columns, the primary-location index or any migration
  row or the report-summary ledger to roll back. If the previous build cannot
  run against the migrated schema, keep
  pilot access paused and prepare a forward fix instead of reversing the
  schema.
- [ ] **R3 — No export kill switch assumed.** There is no `EXPORT_*` pause
  flag. `AI_DRAFTS_PAUSED`, `SCANS_PAUSED` and `MAIL_PAUSED` control only their
  named providers and require a deployment/promotion to take effect. Rollback
  means stopping access and restoring the previous application build; it is not
  a database rollback.

### 4.2 Stop-and-rollback procedure (use on any trigger)

Stop the test immediately for any of: a user reads or exports another
workspace's or location's data; a nonmember, viewer or revoked member exports;
an unapproved or superseded version exports; a first export is counted twice
or the allowance block fails; a paid, publish or insights action occurs; the
deployment/journal does not match the frozen candidate; a secret, token or
unredacted personal data reaches logs or evidence; or the approved path returns
an unexplained 5xx/503.

1. **Stop traffic.** Disable pilot alias access or promote the previous
   deployment **P** to the pilot alias. Keep Deployment Protection in place and
   do not open another window to repeat the failing case. Record detector, UTC
   time and affected workspace/version/delivery IDs.
2. **Contain.** Remove provisional test memberships or disable the pilot alias
   if needed. If a provider is unexpectedly active, set its named pause flag
   only if the rollback target supports it; otherwise isolate at the provider
   or alias. Never paste credentials into evidence.
3. **Restore the application build only.** Promote **P** and record old/new
   deployment IDs, operator and UTC time. Do not restore a database snapshot
   over the live target and do not edit or delete `audit_events`,
   `output_versions`, `deliveries`, `workspace_usage` or
   `workspace_tier_events`. A counted delivery remains counted and an approval
   remains recorded.
4. **Verify the restored state.** Alias resolves to **P**; pilot sign-in and
   workspace loading work; Q1/Q2/Q3/Q4/Q5/Q6 show the same membership,
   approvals, deliveries and usage as before rollback; out-of-scope and
   removed-member checks still fail closed. Record safe IDs only.
5. **Notify and decide.** Notify the support/triage owner and pilot release
   owner. Record incident category, affected test identities (labels only),
   decision and follow-up owner. Do not re-run the failing acceptance case on
   the same alias until a new candidate contains a reviewed fix and passes the
   gates again. Create a new fresh test workspace for the re-run; do not delete
   or decrement prior delivery/usage rows.

## 5. Hosted owner journeys

Run the HK journey first, then the TW journey in a separate clean browser
profile with a different approved owner identity. All steps are performed by
the test owner unless marked operator. `V(vN)` means the Q3 query for that
version; `U` is Q4; `D` is Q5; `S` is Q6; `A` is Q7.

Do not click **Copy text / 複製** during these journeys. Both `copy` and
`export` consume the first delivery of a version; use only the Download
control. A second delivery row with `counted: false` from a clean session is
allowed; more than one counted row for the same version is a failed count
check.

### 5.1 Hong Kong journey (`zh-HK`, `hk`, `Asia/Hong_Kong`)

- [ ] **HK-1 — Verified owner reaches the right workspace.** Sign in using the
  approved hosted method for O-HK. Confirm the URL is
  `/<locale>/owner/<hk-slug>` (or onboarding for that workspace) and the
  workspace/shop name matches the HK fixture. Record UTC time, `user_id`, and
  workspace ID; Q1 shows exactly one accepted `owner` membership for that
  user.
- [ ] **HK-2 — Owner/onboarding invariant.** If onboarding was not complete,
  complete it once for the HK location before the P8 baseline. If it was
  already complete, do not reset it. Q2 shows exactly one `is_primary` location
  for the workspace and no duplicate primary. If onboarding was completed in
  this run, record the location's current `ig_handle` and `website_url`, change
  the Instagram handle in the owner UI to a harmless pilot handle, reopen the
  onboarding link for the same claim and resubmit it; Q2 still shows the
  owner-edited handle, the same website and one primary location. Record the
  audit job ID (not the onboarding link or report slug). If this workspace is
  pre-onboarded and this run does not use the claim-resubmit path, mark only
  this replay sub-check `not run` and record the owner path; do not record it
  as passed.
- [ ] **HK-3 — Correct action and unapproved draft.** From Home/Tasks open the
  prepared HK action (or use its owner URL with the correct workspace and
  action IDs). The page shows the HK location context and the v1 marker; V(v1)
  confirms `template_key = review-response`, `offer_id IS NULL`,
  `alt_text_is_null = true`, and the expected version number and body hash.
  Record the baseline U values and confirm the period will not change during
  the run.
- [ ] **HK-4 — Unapproved export is refused.** Before approval, no enabled
  download control exists. In a same-origin browser console on the action page,
  run the export request below with the known `v1` and let it print only the
  status and error field (never paste cookies). Expected HTTP `409` with
  `{"error":"not_approved"}`. Q5/D has no counted delivery for `v1` and U is
  unchanged.

  ```js
  await fetch("/api/versions/<v1_uuid>/export", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode: "export", idempotency_key: crypto.randomUUID() })
  }).then(async r => ({ status: r.status, body: await r.json() }))
  ```

- [ ] **HK-5 — Approve exactly `v1`.** In the owner UI choose **Confirm this
  version** (`確認呢一版` in `zh-HK`), then confirm in the dialog. Record the
  version ID, version number and UTC time. V(v1) shows `approval_state =
  approved`, `approved_by` equal to O-HK's `user_id`, `approved_at` set and no
  other approved version for this action. U is unchanged; S still shows zero
  side-effect rows and `tier = lite`.
- [ ] **HK-6 — First download, counted once.** In the delivery/version details
  (expand the workflow details if collapsed) click **Download text file**
  (`下載文字檔`), not Copy. Record response HTTP `200`, `counted: true`, the
  `deliveryId`, returned usage period/count/allowance, and downloaded filename
  and SHA-256 hash. The file hash equals V(v1)'s `body_sha256`; the file contains
  `PILOT-<run>-HK-01`; the filename is `review-response-v{version_no}.md`. Q3
  shows `first_exported_at` set and
  `delivery_state = exported`; Q5 shows one delivery for `v1` with
  `counted_rows = 1`; U shows `approved_deliveries = 1` (allowance 3); A shows
  one `delivery.exported` event with `counted = true`; S remains all zero and
  `stripe_*` null.
- [ ] **HK-7 — Repeat does not count again.** Reload the action page; the
  button now reads **Export again (not counted twice)**
  (`再次匯出（不重複計算）`). Click it and download again. Response is HTTP
  `200`, `counted: false`, and the same `deliveryId`; the file hash is
  identical; U remains 1; Q5 still shows one counted row for `v1`. In a second
  clean owner browser session (if the approved sign-in permits it), download
  `v1` again: a new `deliveryId` and second delivery row are allowed, but
  `counted: false`, exactly one counted row for `v1`, and U still 1. Record
  whether this clean-session variant was run.
- [ ] **HK-8 — An edit requires fresh approval and supersedes old approval.**
  In the owner's first tab use **Edit** (`改稿`) and save a new manual version
  containing `PILOT-<run>-HK-02`; record `v2` ID/number and V(v2) body hash.
  V(v2) is unapproved; exporting it returns HTTP `409` `not_approved` and
  changes nothing. Approve `v2` through the UI. V(v1) now has
  `approval_state = superseded`; V(v2) is `approved` by O-HK. A direct export
  request for `v1` with a new random key returns HTTP `409` `not_approved` and
  adds no delivery. Download `v2` once: HTTP `200`, `counted: true`, hash
  equals V(v2), U becomes 2, and Q5 has one counted row each for `v1` and `v2`.
- [ ] **HK-9 — Lite allowance blocks the fourth counted version.** Create and
  save `v3` (`PILOT-<run>-HK-03`), approve it and download it once: HTTP `200`,
  `counted: true`, U becomes 3, exactly three counted rows across the HK
  workspace. Create and save `v4` (`PILOT-<run>-HK-04`) and approve it; its
  export must fail with HTTP `409` `{"error":"allowance_exceeded"}` (via a
  download click or direct request). U remains 3, Q5 adds no counted row for
  `v4`, and V(v4) remains approved. Record the alert/message shown. If the U
  period rolls over during the run, the allowance proof is invalid: record
  blocked and repeat with a fresh workspace in one period.
- [ ] **HK-10 — No side effects and session end.** Run S: `publish_deliveries`,
  `published_versions`, `insight_rows`, `checkout_rows` and `tier_event_rows`
  are all zero; `tier = lite`; Stripe IDs are null. Sign out from the account
  menu, press Back and reload the action URL: no workspace data is visible and
  the app sends you to sign-in. A fresh request to the export endpoint now
  returns HTTP `401` and no delivery is created. Record final UTC time and
  counts.

### 5.2 Taiwan journey (`zh-TW`, `tw`, `Asia/Taipei`)

Use a fresh workspace, a distinct O-TW identity and the TW markers. Do not
change the HK workspace or reuse its values.

- [ ] **TW-1 — Verified owner reaches the right workspace.** Sign in as O-TW
  in a clean profile. The URL is `/<locale>/owner/<tw-slug>` and the fixture
  matches the TW shop and market. Q1 returns one accepted `owner` for the
  workspace. Record UTC time, user ID and workspace ID.
- [ ] **TW-2 — Owner/onboarding invariant.** If onboarding was incomplete,
  complete it once for the TW location before the P8 baseline; otherwise do
  not reset it. Q2 shows exactly one primary location. If onboarding happened
  in this run, record the current `ig_handle` and `website_url`, edit the pilot
  Instagram handle,
  reopen the claim onboarding link and resubmit; confirm Q2 still shows the
  edited handle, the same website and one primary location. If no replay path
  applies, mark only this sub-check `not run` with the reason.
- [ ] **TW-3 — Correct prepared draft.** Open the TW action from Home/Tasks
  using a fresh clean profile. The page shows the TW context and
  `PILOT-<run>-TW-01`; V(v1) shows `review-response`, null `offer_id`, null
  `alt_text`, the expected version number and body hash. Record baseline U and
  the period.
- [ ] **TW-4 — Unapproved export is refused.** With no enabled download
  control, run the same console request against TW `v1` with a random key.
  Expected HTTP `409` `not_approved`, no delivery row, U unchanged.
- [ ] **TW-5 — Approve exact `v1`.** Click **Confirm this version**
  (`確認這一版` in `zh-TW`), confirm the dialog, and record the version ID and
  time. V(v1) shows approved, `approved_by = O-TW`, U unchanged and S zero.
- [ ] **TW-6 — First download, counted once.** Click **Download text file**
  (`下載文字檔`) in the delivery/version details (not Copy). Record HTTP `200`,
  `counted: true`, `deliveryId`, usage period/count/allowance, filename and
  SHA-256. The hash equals V(v1)'s `body_sha256`; the file contains
  `PILOT-<run>-TW-01`; the filename is `review-response-v{version_no}.md`. Q3
  has `first_exported_at` set and
  `delivery_state = exported`; Q5 has one counted row for v1; U is 1 with
  allowance 3; A has `delivery.exported` counted true; S remains zero with
  null Stripe IDs.
- [ ] **TW-7 — Repeat does not count again.** Reload and click **Export again
  (not counted twice)** (`再次匯出（不重複計算）`). Record HTTP `200`,
  `counted: false`, same `deliveryId`, identical file hash and U still 1.
  Optionally repeat from a clean session: a new delivery row with
  `counted: false` is allowed, still one counted row for v1 and U unchanged.
- [ ] **TW-8 — Edit requires fresh approval and supersedes `v1`.** Save `v2`
  with `PILOT-<run>-TW-02`, try export before approval (HTTP `409`
  `not_approved`, no change), approve `v2`, then verify v1 is `superseded` and
  a new-key export of v1 returns `409` `not_approved` with no delivery.
  Download v2 once: `counted: true`, hash equals V(v2), U becomes 2, one
  counted row per v1/v2.
- [ ] **TW-9 — Lite allowance blocks the fourth counted version.** Save,
  approve and download v3 (`PILOT-<run>-TW-03`) once: `counted: true`, U
  becomes 3. Save and approve v4 (`PILOT-<run>-TW-04`); its export returns
  HTTP `409` `allowance_exceeded`, adds no counted delivery and U stays 3.
  Record the allowance message. A period change during the run makes this
  sub-check `blocked`.
- [ ] **TW-10 — No side effects and session end.** S shows every side-effect
  count zero, `tier = lite`, null Stripe IDs. Sign out, go Back and reload;
  no workspace content appears, and an export request from a fresh session
  returns HTTP `401` with no delivery. Record final UTC time and counts.

## 6. Denial and revocation checks

Run these against both existing approved test versions where practical (use an
approved version so version-state checks cannot explain the refusal). For each
case, capture HTTP status/error, UTC time, relevant opaque IDs and before/after
Q5/U counts. Use the same-origin console request shown in HK-4; never paste a
session cookie or token into notes. A browser page redirect alone is not proof:
the server-side status and unchanged delivery/usage counts are required.

- [ ] **D1 — No app session.** In a clean browser profile that has passed any
  Vercel Deployment Protection gate but has no app session, open the action
  URL. Expected: redirect to app sign-in, no marker/action content. Run the
  export request for an approved version; expected HTTP `401`
  `{"error":"unauthenticated"}`. Q5/U unchanged.
- [ ] **D2 — Signed-in unrelated account.** Sign in as the prepared unrelated
  approved identity (no membership in either workspace). Open the action URL;
  expected redirect to `/owner/select-workspace?denied=<slug>` (or no workspace
  content), with no marker or draft text. Export request for the known version
  returns HTTP `403` `{"error":"forbidden"}`. Q5/U unchanged.
- [ ] **D3 — Valid owner of the other workspace.** In O-TW's session, request
  the HK action/version URL and export endpoint (and the reverse in O-HK's
  session). Expected HTTP `403` `forbidden` for the API, no HK/TW content in
  the response, no delivery row, no usage change. Record both directions.
- [ ] **D4 — Viewer in the same workspace.** Sign in as the accepted viewer
  fixture. The action page may show read-only content, but no enabled approve
  or download control; export and approve API calls return HTTP `403`
  `forbidden`. Q5/U unchanged.
- [ ] **D5 — Manager outside location scope.** Sign in as the accepted manager
  whose `location_scope` contains only the other location. Open the target
  action page: approve/export controls are disabled or absent for that target.
  Export and approve requests for that out-of-scope target return HTTP `403`
  `forbidden`; Q5/U unchanged. (An in-scope manager is allowed by the product
  policy and is not a denial failure.)
- [ ] **D6 — Removed member with an existing session.** While the provisional
  viewer or manager test member is signed in, an authorized owner/operator
  removes that test membership through the Team control (or the approved
  membership API; never remove an owner). In the removed member's existing
  browser, reload the action page: no workspace content, redirect to
  select-workspace/sign-in. Export request returns HTTP `403` (or `401` if the
  session is also invalidated); no delivery/usage change. Record membership ID
  absence and UTC time.
- [ ] **D7 — Sign-out and stale browser history.** The owner signs out, presses
  Back and reloads the workspace/action URL in both owner locales. No private
  content or marker is rendered; the server redirects to sign-in. A copied
  console export request returns HTTP `401`; no delivery is created. Record
  the final Q5/U counts.
- [ ] **D8 — No optional controls.** With the flags from section 3.2 in their
  required states, neither journey shows Publish to Google, Publish to
  Instagram, Instagram insights, checkout/payment actions or model/scan
  triggers. S remains all zero; delivery and usage rows match only the
  documented three counted exports per market. A visual control rendered is
  not enough to mark a failure if it is disabled, but an enabled/working paid,
  publish or insights action is an immediate stop trigger.

The viewer and scoped-manager rows require their prepared memberships. An
in-scope manager is **allowed** to approve/export; do not treat that policy
result as a defect.

## 7. Evidence log and decision

Copy these rows into the chosen release-evidence record, or keep this file as
the run record. Use `not run` until the exact hosted check is actually
performed. Store screenshots and downloaded files only in the approved
access-controlled location; redact account identifiers and never commit
tokens, auth links, customer content or unhashed draft bodies.

| ID | Check | Status | UTC | Deployment / safe IDs | Evidence or limitation |
|---|---|---|---|---|---|
| P1 | Frozen candidate and green CI | not run | | | |
| P2 | Isolated target and access protection | not run | | | |
| P3 | `neon:readiness` ready on target | not run | | | |
| P4 | Journal through the frozen candidate (including `0035` for L6) and no missing columns | not run | | | |
| P5 | One primary location per workspace | not run | | | |
| F1 | Flags and spend controls verified (section 3.2) | not run | | | |
| P6 | Fresh HK/TW workspaces and initial drafts | not run | | | |
| P7 | Denial fixtures prepared | not run | | | |
| P8 | Baseline counts and workspace-local period recorded | not run | | | |
| R1 | Rollback alias rehearsal C→P→C | not run | | | |
| R2/R3 | Rollback target valid; no export kill switch assumed | not run | | | |
| HK-1…HK-10 | HK owner journey | not run | | | |
| HK-4, HK-8, HK-9 | Unapproved, superseded and allowance boundaries | not run | | | |
| TW-1…TW-10 | TW owner journey | not run | | | |
| TW-4, TW-8, TW-9 | Unapproved, superseded and allowance boundaries | not run | | | |
| D1–D8 | Denials, revocation and no optional controls | not run | | | |
| S1 | Q6 all zero, lite/stripe null after runs | not run | | | |

For both markets, final acceptance requires: three counted deliveries per
workspace (v1, v2, v3), each counted exactly once; repeat export of v1 (same
key and clean session if run) not counted; v1 export refused after v2
approval; v4 export refused by the Lite allowance; one primary location per
workspace; no cross-workspace, viewer, scoped-out or removed-member export;
and no paid, publish or insights side effects.

### Final sign-off

| Question | Answer |
|---|---|
| Candidate commit and deployment ID | |
| HK owner journey | not run |
| TW owner journey | not run |
| Required denials (D1–D8) | not run |
| Rollback rehearsal R1 and named rollback operator | not run |
| Paid/publish/insights gates stayed off | not run |
| Evidence location and retention owner | |
| Release decision (`pass` / `block`) and authorizer | |

Any required row that is `failed` or `blocked` means **block**. A later re-run
needs a fresh frozen candidate/target or fresh workspaces as applicable, not a
reset of the ledger.

## 8. Source anchors

These references explain the checklist's hard checks; they are implementation
references, not hosted results.

- Export response, exact-version approval and first-delivery counting:
  `app/api/versions/[versionId]/export/route.ts`,
  `neon/migrations/0032_publish_accounting_boundaries.sql` and
  `neon/migrations/0004_atomic_operations.sql`.
- Download filename, optional appended export text, copy/download controls and
  labels: `components/workspace/action-detail/editor-actions.ts`,
  `components/workspace/action-detail/approval-panel.tsx`,
  `lib/workspace/format.ts`, `lib/copy-action.ts` and `lib/workspace/client.ts`.
- Authorization, location scope and revocation: `lib/auth.ts`,
  `lib/workspace/page-context.ts`, `lib/workspace/action-detail-props.ts`,
  `app/api/actions/_shared/mutation.ts`, and
  `app/api/workspaces/[workspaceId]/members/route.ts`.
- Migration and readiness: `neon/migrations/0034_studio_import_and_answer_durability.sql`,
  `neon/migrations/0035_report_summary_runs.sql`,
  `docs/operations/studio-readiness.md`, `docs/operations/check-missing-columns.sql`
  and `scripts/neon/readiness.ts`.
- Feature switches and pause semantics: `.env.example`,
  `lib/studio/flag.ts`, `lib/workspace/conversation-flag.ts`,
  `lib/workspace/offers-flag.ts` and
  `docs/implementation/owner-platform-v1/INCIDENT-RUNBOOK.md`.
- Rollback preservation and history rules:
  `docs/implementation/owner-platform-v1/INCIDENT-RUNBOOK.md` §8 and
  `docs/implementation/owner-platform-v1/BUSINESS-AND-HOSTED-DECISIONS.md`.
