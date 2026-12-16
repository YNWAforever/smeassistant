# Validated Owner Studio pilot AI sessions

This restricted operator workflow temporarily enables the approved Preview alias for one bounded Owner Studio rehearsal, then restores pause and removes temporary deployments. It never sends provider inference itself.

**Current rollout status:** live `--apply` is deliberately refused. The reservation transaction does not yet enforce the per-session ceiling (Task 5), so `--apply` returns `session_cap_unavailable` before writing a journal or changing Vercel. Read-only preflight and `--restore` are available.

## Fixed scope

The command is pinned to `codex/studio-reliability-pilot` and accepts only an alias in the isolated `smeassistant-*.vercel.app` pattern. It verifies all of the following before any live mutation:

- `AI_DRAFTS_PAUSED`, `MAIL_PAUSED` and `SCANS_PAUSED` resolve to exactly `true`.
- The source deployment is `READY`, belongs to the pinned project, is a Preview deployment, and matches the exact commit SHA and branch.
- The alias is SSO-protected and currently points at that source deployment.
- The budget is readable, unblocked, fully settled and leaves at least the approved number of reservations.
- The approval window is at most 20 minutes and starts no earlier than `approvedAt`; the one operator turn must stop at least 90 seconds before `windowEnd`.
- The local `.vercel/project.json` matches both the pinned project and team IDs.

Temporary deployments are created with deployment metadata `pilotSessionId=<session UUID>`. This marker and the exact project, commit, branch and Preview checks are required before any temporary deployment can be removed.

## Provision the read-only ledger role

Use a dedicated database login that can only read the two pilot ledger tables. Do not use the application runtime role, a role with table write grants, or a role that is a member of `sme_app_runtime`.

The pilot tables have row-level security enabled. On the isolated Preview branch, provision a SELECT-only role and two SELECT policies. The exact login password stays in the operator secret store.

```sql
-- Illustrative names. Run on the isolated Preview branch only.
-- Keep the password out of source control and shell history.
create role pilot_session_reader login nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
grant usage on schema public to pilot_session_reader;
grant select on rate_limit_buckets, audit_events to pilot_session_reader;

create policy pilot_session_reader_buckets
  on rate_limit_buckets for select to pilot_session_reader using (true);
create policy pilot_session_reader_audit
  on audit_events for select to pilot_session_reader using (true);
```

The CLI opens a `REPEATABLE READ, READ ONLY` transaction and never issues `FOR UPDATE`, so this role needs no write or lock privileges. Its connection string goes only into `PILOT_AI_SESSION_DATABASE_URL`.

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

Keep the approval JSON in the restricted operator folder. No credential belongs in it.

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

The output is one JSON result. `outcome: "dry_run"` means the exact candidate, alias, controls and ledger passed. `atomicReservationCapAvailable: false` means live activation must stay blocked.

## Live session

Choose a private journal path outside Git. Use a new path for each approved session. The parent directory may be created, and the journal is written atomically with owner-only permissions where the platform supports them. On Windows, restrict access to the containing directory with an ACL.

```text
pnpm ops:pilot-ai-session --approval <approval.json> --journal <private-session.json> --apply
```

While Task 5 is pending this command exits with `session_cap_unavailable` before any mutation. Do not bypass the check by editing pause flags or moving the alias manually.

Once Task 5 wires `supportsAtomicReservationCap`, the workflow is:

1. Write `prepared` to the private journal with a fresh session UUID.
2. Change only the branch Preview `AI_DRAFTS_PAUSED` value to its accepted off value (`""`) and verify the effective controls.
3. Redeploy from the exact source with the session metadata marker, persist the temporary deployment in the journal, and wait for it to become `READY` before the turn deadline.
4. Move the alias to the temporary deployment, recheck SSO, controls and ledger, then print the bounded interactive window.
5. After the operator completes the single turn, presses Enter, interrupts with Ctrl+C, hits the deadline, or any step throws, pause AI first, restore the source alias, verify source readiness and SSO, and remove only exact session deployments.

Control updates use only `true` or `""`; values such as `false` are treated as configuration errors and fail closed.

## Crash and expiry recovery

The journal contains no credentials, but it contains deployment and workspace identifiers. Keep it private.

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

If any identity, discovery, removal, retirement or verification check fails, the result is `restore_failed` and the journal retains the discovered deployment IDs. Keep AI paused, inspect the failure, and rerun the same `--restore` command. A normal `--apply` refuses to reuse an existing journal path.

## Verified local behavior

Task 4 unit tests cover:

- shell-free argument preservation (including an empty value), command timeout, output cap, Windows shim rejection and fixed error codes;
- strict approval, journal, project-link and pinned-scope validation;
- read-only plan, fail-closed live apply, window and budget checks, invalid or missing pause values, deployment/alias/project mismatches and exact activation verification;
- interruption, deadline, build failure, journal write failure, alias rollback failure, pause restore failure, deletion failure and resumed cleanup;
- crash-window discovery using session metadata, SSO and temporary URL retirement probes, and refusal to delete mismatched journal entries.

The disposable PostgreSQL integration test proves that a SELECT-only role with SELECT-only RLS policies reads the exact ledger state and fails closed on a hold without `FOR UPDATE` or write privileges.
