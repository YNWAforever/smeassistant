# Validated Owner Studio pilot AI sessions

This restricted operator workflow temporarily enables the approved Preview alias for one bounded Owner Studio rehearsal, then restores pause and removes temporary deployments. It never sends provider inference itself.

Live `--apply` is available after the Preview branch has the two session variables below. The reservation transaction enforces the approved per-session ceiling atomically below the global 20-slot ledger. No live session or hosted environment change is part of the local Task 5 implementation.

## Fixed scope

The command is pinned to `codex/studio-reliability-pilot` and accepts only an alias in the isolated `smeassistant-*.vercel.app` pattern. It verifies all of the following before any live mutation:

- `AI_DRAFTS_PAUSED`, `MAIL_PAUSED` and `SCANS_PAUSED` resolve to exactly `true`.
- The source deployment is `READY`, belongs to the pinned project, is a Preview deployment, and matches the exact commit SHA and branch.
- The alias is SSO-protected and currently points at that source deployment.
- The budget is readable, unblocked, fully settled and leaves at least the approved number of reservations.
- The approval window is at most 20 minutes and starts no earlier than `approvedAt`; the one operator turn must stop at least 90 seconds before `windowEnd`.
- The local `.vercel/project.json` matches both the pinned project and team IDs.
- Before unpause, the branch Preview environment is set to the fresh journal session UUID and the exact approved 1–3 reservation cap, then read back with the effective controls.

Temporary deployments are created with deployment metadata `pilotSessionId=<session UUID>`. This marker and the exact project, commit, branch and Preview checks are required before any temporary deployment can be removed.

## Provision the narrow read-only operator views

The reviewed isolated-branch provisioner `scripts/ops/pilot-ai-operator-views.sql` creates a separate `pilot_ops` schema with two security-barrier views. It is intentionally outside the shared migration chain because it belongs only to the protected Preview operator setup. The application runtime receives no access to this schema.

| View | Exposed columns | Row boundary |
| --- | --- | --- |
| `pilot_ops.pilot_ai_budget` | `bucket_key`, `request_count` | Keys beginning `studio-preview-ai:` |
| `pilot_ops.pilot_ai_ledger_events` | `id`, `idempotency_key`, `event`, `payload`, `created_at` | Keys beginning `pilot-ai:v1:` |

Create the dedicated `pilot_session_reader` login directly with the isolated project owner connection before running the provisioner. In this Neon environment the CLI `roles create` path assigned the new login to `neon_superuser`, which bypassed the intended boundary. Do not use that default for this operator role. Generate a long random database password in memory, pass it as a SQL parameter through `format(... %L ...)`, and store only the encrypted reader connection in the restricted operator secret store.

```sql
create role pilot_session_reader login password :reader_password
  nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 4;
```

Verify through `pg_roles` and `pg_auth_members` that the login has all those restrictions and no role memberships, including no `neon_superuser` or `sme_app_runtime`. Never place its database password in Vercel application variables, source control or logs. If a control-plane-created attempt has excess privileges, drop only the pilot_ops objects and that newly created role, then recreate it with the explicit attributes.

The provisioner grants only schema usage and `SELECT` on the two views when that login exists. It removes `PUBLIC` and runtime access. The reader receives no privilege on `rate_limit_buckets`, `audit_events` or any other application table. The views execute with their migration-owner privileges, and their fixed predicates limit visibility to pilot records before caller predicates are applied.

The operator CLI uses `readPilotAiStatusFromOperatorViews`, which reads only these views in a `REPEATABLE READ, READ ONLY` transaction with no `FOR UPDATE`. The normal application `readPilotAiStatus` path keeps reading the application tables with its existing connection. Reconciliation uses its separate restricted runner and signed workflow.

Verify provisioning through the reader login itself. It must see only pilot rows, succeed through the views, and receive `42501` for direct base-table reads or any write. Check the role attributes and effective grants through the migration owner. A missing view grant reports `blocked: true` rather than falling back to base tables.

```sql
select bucket_key, request_count from pilot_ops.pilot_ai_budget;
select idempotency_key, event, payload, created_at
from pilot_ops.pilot_ai_ledger_events
order by id;
```

Do not run those queries through an owner or runtime connection for preflight evidence. Use the dedicated reader connection. The views are read-only by privilege. A failed or absent read must remain blocked.

## Provision the Preview session variables

Create both variables as branch-specific Preview environment variables for `codex/studio-reliability-pilot` before the first live session. The operator updates their values through `vercel env update`, so they must already exist.

| Variable | Initial placeholder | Updated before every live unpause |
| --- | --- | --- |
| `STUDIO_PREVIEW_AI_SESSION_ID` | `00000000-0000-4000-8000-000000000000` | Fresh UUID generated for the signed operator journal |
| `STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS` | `1` | The approval's `maxAdditionalReservations`, from 1 to 3 |

Keep both values on the isolated Preview branch only. `resolvePilotAiPolicy` treats a missing, malformed or out-of-range pair as `pilot_session_invalid` while strict Preview dispatch is unpaused. `pilotAiLedger.reserve` independently validates the active policy, tags each `pilot.ai_reserved` payload with `pilot_session_id`, and counts all reservations for that ID under the same budget-row lock that protects the global 20 slots.

The cap covers every turn, classifier, classifier retry, answer, measured empty-stream fallback and action-backed draft in the approved session. Once the session count reaches its ceiling, the ledger returns `ai_budget_reached` before incrementing the global counter or dispatching the provider, even when global slots remain. A new approved session must use a fresh UUID. Existing historical reservations without `pilot_session_id` remain valid and count only against the global 20-slot ledger.

## Optional OpenCode Go standby

Store the standby API key as a sensitive `STUDIO_PREVIEW_OPENCODE_STANDBY_API_KEY` on Preview for `codex/studio-reliability-pilot` only. Use an authorized OpenCode Go API key for the pinned model. Confirm available allowance from the provider account without sending inference, then record the service identity and key slot in the private rehearsal approval.

Leave `STUDIO_PREVIEW_OPENCODE_KEY_SLOT` unset or `primary` by default. Select `standby` on that same branch while AI is paused, before creating the deployment for a separately approved session. Switch back to `primary` while paused when finished with the standby. The saved deployment's configuration determines which API key it uses. An absent standby secret or invalid selection blocks dispatch. Each attempt uses one key, including after a provider error. The same ledger, unresolved-usage block and session cap apply to either selection.

## Per-owner allowance and control-plane status

Set `STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS` on Protected Preview for the same isolated branch as the budget. It is required whenever the pilot policy is active. The value must be an integer from 1 through 20. An absent or invalid value makes `resolvePilotAiPolicy` return `pilot_owner_allowance_invalid`, which blocks dispatch.

The value is a pilot allowance for each workspace in `STUDIO_CAMPAIGN_WORKSPACE_IDS`, not a daily allowance. The reservation transaction enforces the global twenty-slot cap, the per-owner ceiling and the per-session one-to-three cap together under the budget-row lock. An owner counted from prior reservations of that workspace receives `ai_budget_reached` before any reservation is inserted or provider is contacted. A pending or unknown settlement continues to block all later reservations. The allowance is projected from the same authoritative ledger and is never stored as a second balance. A refused request creates no event and consumes no reservation.

For a pilot where each owner may consume at most six reservations:

```text
STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS=6
```

The operator read-back also returns secret-free metadata: model, base URL, selected key-slot name, whether the selected credential is present, the owner allowance, and the approved workspace IDs. It never prints an API key value.

### Read-only operator status

Run the status command with the existing restricted reader connection. The command never changes Vercel controls or calls an LLM provider.

```text
pnpm ops:pilot-ai-control --status
```

To include one or more private session journals and recorded usable-result counts:

```text
pnpm ops:pilot-ai-control --status --journal <private-journal.json> --outcomes <private-outcomes.json>
```

`--outcomes` accepts a private file shaped as `{"version":1,"usableOutcomes":{"<workspace-uuid>":2}}`. That is an operator-attested study count. It is displayed separately from reservations and token settlements so generated drafts are never counted as business outcomes.

The report includes:

- Effective AI, mail and scans controls, session configuration, and the owner allowance.
- Model, endpoint, key-slot name, presence of the selected credential, and provider health derived from the latest authoritative settlement. Health remains `unverified` until terminal usage evidence exists.
- Global reservations used and remaining, plus each approved owner's reservations, allowance, remaining allowance, pending, reported, rejected and unknown settlements, missing attribution, and token totals.
- Each supplied session journal from `prepared` through `active`, `restored`, or `restore_failed`, with its reservation count and settlement state.

The command exits nonzero when critical alerts are present. Alerts include missing credentials, invalid allowance, unavailable or invalid ledger, unknown settlement, missing provider attribution, stale prepared or active journal, failed restoration, and an active session that still needs its restore command. A journal older than 25 minutes and not restored is reported as stale. A warning is informational and does not itself authorize any session.

### Emergency pause and recovery

`pnpm ops:pilot-ai-control --pause` writes only the branch Preview `AI_DRAFTS_PAUSED=true` value through the existing fail-closed adapter. It retries the write and bounded read-back, and reports the observed AI, mail and scans control state. It never unpauses and prints no secret. It is the emergency path that needs no application deployment.

After an emergency pause, run the existing recovery for each affected private journal:

```text
pnpm ops:pilot-ai-session --restore <private-session.json>
```

Recovery restores and verifies all pauses, returns the alias to the approved source deployment, removes the session's temporary deployments, and records `restored` or `restore_failed`. It remains valid after the approval window has expired. Keep the Preview paused and inspect any failed recovery before creating another approval.
## Operator environment

Use the already authenticated Vercel CLI in the linked project directory. No Vercel token or provider key is passed on the command line or printed.

```text
AI_DRAFTS_PAUSED=true
PILOT_AI_SESSION_DATABASE_URL=<read-only Preview connection>
PILOT_AI_SESSION_BUDGET_ID=<approved budget identifier>
PILOT_AI_SESSION_TEAM_ID=<pinned team ID>
PILOT_AI_SESSION_PROJECT_ID=<pinned project ID>
PILOT_AI_SESSION_ALIAS=<pinned isolated Preview alias>
PILOT_AI_SESSION_VERCEL_CWD=<directory containing the pinned .vercel/project.json>
```

Optional pinned Vercel CLI settings:

```text
PILOT_AI_SESSION_VERCEL_CLI=<absolute path to Vercel CLI vc.js>
PILOT_AI_SESSION_COMMAND_TIMEOUT_MS=30000
PILOT_AI_SESSION_PROBE_TIMEOUT_MS=10000
PILOT_AI_SESSION_POLL_MS=5000
```

On Windows the CLI executes the Vercel JavaScript entrypoint with Node and `shell: false`. It rejects an unmapped `.cmd` or `.bat` shim. Arguments are passed as a vector, so the empty `--value ""` that turns `AI_DRAFTS_PAUSED` off is preserved.

The operator's own `AI_DRAFTS_PAUSED=true` variable is a local guard. The remote branch Preview value is the authoritative check.

## Approval file

Keep the approval JSON in the restricted operator folder. No password belongs in it.

```json
{
  "version": 1,
  "operatorCode": "OP-PILOT-01",
  "workspaceId": "<workspace UUID>",
  "locationSlug": "primary",
  "commitSha": "<40 lowercase hex characters>",
  "branch": "codex/studio-reliability-pilot",
  "projectId": "<pinned project ID>",
  "teamId": "<pinned team ID>",
  "sourceDeploymentId": "<dpl_source>",
  "alias": "<pinned isolated Preview alias>",
  "budgetId": "<approved budget identifier>",
  "maxAdditionalReservations": 3,
  "approvedAt": "2026-12-17T00:00:00.000Z",
  "windowStart": "2026-12-17T00:05:00.000Z",
  "windowEnd": "2026-12-17T00:25:00.000Z"
}
```

All timestamps must be canonical UTC ISO-8601. `maxAdditionalReservations` is 1–3. Approval, project, team, alias and budget must match the pinned environment.

## Read-only preflight

Run the plan form first. It creates no journal and does not change a pause flag, alias, deployment or ledger row.

```text
pnpm ops:pilot-ai-session --approval <approval.json>
```

The output is one JSON result. `outcome: "dry_run"` means the exact candidate, alias, controls and ledger passed. `atomicReservationCapAvailable: true` confirms the application enforces the per-session cap in the reservation transaction.

The preflight also reads the global budget and the approved workspace's prior reservations together from the restricted `pilot_ops` views in one read-only snapshot. It refuses missing, malformed or mismatched owner policy metadata, a workspace outside `STUDIO_CAMPAIGN_WORKSPACE_IDS`, unavailable owner usage, and any approval whose `maxAdditionalReservations` exceeds either the global or workspace allowance. The workspace is checked against the deployed cohort rather than inferred from the approval file.

For example, with an owner ceiling of six and four prior reservations for that workspace, the largest safe approval is two:

```json
{
  "outcome": "dry_run",
  "ownerAllowanceBefore": { "reservationsUsed": 4, "allowance": 6, "remaining": 2 }
}
```

The approval's `maxAdditionalReservations` is already capped at three by schema validation. The remaining allowance may be smaller, so the preflight never raises that cap. An insufficient workspace allowance returns `owner_allowance_insufficient`, a workspace outside the deployed cohort returns `workspace_not_allowed`, malformed or mismatched deployment policy returns `owner_configuration_invalid`, and unavailable owner usage returns `owner_budget_unavailable`. These checks happen before a journal is written, a pause flag changes, a deployment is created or a turn is available.

Before activation, the runner rechecks the owner ceiling, workspace cohort and budget binding against the refreshed branch controls. It also compares the refreshed owner reservation count with the preflight value. A change returns `activation_owner_policy_changed` or `activation_owner_allowance_changed` and follows the normal restoration path: pause AI, restore the source alias and retire the temporary deployment without calling the turn. The atomic reservation transaction remains the final authority if a change occurs after activation.

The limits and restoration behavior are verified with local simulated adapters and a disposable PostgreSQL fixture, without provider inference. A simulated recovery does not replace the separate approval required for any live owner rehearsal.

## Live session

Choose a private journal path outside Git. Use a new path for each approved session. The parent directory may be created, and the journal is written atomically with owner-only permissions where the platform supports them. On Windows, restrict access to the containing directory with an ACL.

```text
pnpm ops:pilot-ai-session --approval <approval.json> --journal <private-session.json> --apply
```

The workflow is:

1. Write `prepared` to the private journal with a fresh session UUID.
2. Set `STUDIO_PREVIEW_AI_SESSION_ID` to that UUID and `STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS` to the approval cap while AI remains paused, then verify the effective controls match exactly.
3. Change only the branch Preview `AI_DRAFTS_PAUSED` value to its accepted off value (`""`) and verify the effective controls plus approved session ID and cap.
4. Create a fresh Preview Git deployment from the exact source commit, project, repository, branch and SHA using current branch environment variables and the session metadata marker. Persist the temporary deployment in the journal and wait for it to become `READY` before the turn deadline.
5. Move the alias to the temporary deployment, recheck SSO, controls, approved session ID/cap and ledger, then print the bounded interactive window.
6. After the operator completes the single turn, presses Enter, interrupts with Ctrl+C, hits the deadline, or any step throws, pause AI first, restore the source alias, verify source readiness and SSO, and remove only exact session deployments.

Control updates use only `true` or `""`; values such as `false` are treated as configuration errors and fail closed.

The adapter uses the deployment API's exact-commit Git source instead of Vercel's clone-style redeploy operation. Vercel redeploy inherits the original deployment settings, which would recreate the old paused environment instead of the branch controls just written.

## Crash and expiry recovery

The journal contains no passwords, but it contains deployment and workspace identifiers. Keep it private.

The `prepared` journal is written before the pause is changed, and temporary deployments carry the session UUID in Vercel metadata. If the process dies after Vercel creates a deployment but before the active journal update, recovery discovers that exact deployment by project plus `meta-pilotSessionId`.

Recovery never needs an active approval window and never invokes an operator turn:

```text
pnpm ops:pilot-ai-session --restore <private-session.json>
```

Recovery action order:

1. Retry setting and verifying all three pause controls.
2. Validate the exact source deployment identity, move the alias back only when the source identity is valid, and verify SSO and source `READY`.
3. Validate each journal-listed deployment against Vercel and the exact session marker. List all deployments tagged with that session ID.
4. Remove only matching temporary deployments, retrying bounded operations, then probe each temporary URL for `404` or `410`; re-list to prove none remain.
5. Write `restored` or `restore_failed` back to the journal.

If any identity, discovery, removal, retirement or verification check fails, the result is `restore_failed` and the journal retains the discovered deployment IDs. Keep AI paused, inspect the failure, and rerun the same `--restore` command. A normal `--apply` refuses to reuse an existing journal path. Recovery does not need to clear the session variables because AI is paused. The stale session ID remains bound to its consumed cap until the next approved `--apply` replaces both values before unpause.

## Verified local behavior

Task 4 and Task 5 unit tests cover:

- shell-free argument preservation (including an empty value), command timeout, output cap, Windows shim rejection and fixed error codes;
- strict approval, journal, project-link and pinned-scope validation;
- read-only plan, fail-closed live apply, window and budget checks, invalid or missing pause values, deployment/alias/project mismatches and exact activation verification;
- interruption, deadline, build failure, journal write failure, alias rollback failure, pause restore failure, deletion failure and resumed cleanup;
- crash-window discovery using session metadata, SSO and temporary URL retirement probes, and refusal to delete mismatched journal entries.
- strict approved-session policy, legacy reservation compatibility, atomic concurrent caps, classifier retries, measured empty-stream fallbacks, exhausted-call refusal before dispatch and the unchanged global 20-slot ledger.

The disposable PostgreSQL integration tests prove the atomic per-session cap and that a SELECT-only role with SELECT-only RLS policies reads the exact ledger state and fails closed on a hold without `FOR UPDATE` or write privileges.
