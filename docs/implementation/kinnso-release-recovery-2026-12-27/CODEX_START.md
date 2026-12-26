# Codex assignment · REL-00

You are implementing the first release recovery ticket for Kinnso OS. **Make and verify the changes in the isolated task workspace. Do not stop after writing a plan.**

1. Select `YNWAforever/smeassistant` on `codex/kinnso-release-recovery-20261227`. Read `AGENTS.md`, the current Neon operating contract in `CLAUDE.md`, and the adjacent README, plan and runbook. Record HEAD and its parent. Confirm that the release base is `5a1e247b23377e79aa3624bbd4d8cfc166b98d21`. If another change has landed, compare it before taking any action. Do not overwrite work or apply the patch twice.
2. With Node 24, pnpm 9.12.0 and an isolated checkout, run the commands below in order. Run the verifier before modifying files. If shallow history hides the base, obtain the parent using the authorized repository connection or report the missing parent. Treat a failed check as a reason to inspect the diff. Do not bypass it with fuzzy or forced patching.
3. Review all 19 changed paths. Keep any corrections necessary for REL-00 small and covered by tests. Check the migration-journal prefix, release contract, role separation, preview discrimination, savepoint settlement and redacted API failure paths. Never edit a committed migration. Do not introduce migration 0033 for this repair.
4. Run the targeted tests first, then heavy gates sequentially. Use disposable owned local services and synthetic data only. If a gate is unavailable, finish the independent checks and report the precise blocker. No paid providers, shared URLs, production credentials or real messages. Do not point fixture tests at a remote database.
5. Return a reviewable local diff with the base and task SHA, changed files including new tests, passed/failed/blocked counts, relevant redacted diagnostics, and recommendations for release review. Leave the handoff files and preview exclusion unchanged. Do not push, open a PR, merge, promote, deploy, modify any hosted system, enable jobs or run live DDL. Keep the release decision on HOLD.
6. Stop after REL-00 and its verification. REL-01 is the next separate change. Outside this assignment are cloud configuration, later roadmap items, social publishing and external agents.

## Run from the repository root

```sh
set -eu
D=docs/implementation/kinnso-release-recovery-2026-12-27
node "$D/verify-handoff.mjs"
git apply --check --whitespace=error-all "$D/REL-00.patch"
git apply --whitespace=error-all "$D/REL-00.patch"
git diff --check
git status --short
corepack pnpm install --frozen-lockfile
corepack pnpm exec vitest run scripts/neon tests/neon-readiness.test.ts lib/operations/preview-databases.test.ts lib/scan/notify-due-schedules.test.ts lib/db/config.test.ts lib/security/migration-hardening-sweep.test.ts rescan-reminder/route.test.ts
```

Use the repository's `.github/workflows/ci.yml` for the complete pipeline and fixture dependencies. Run lint, typecheck, unit and boundary checks. Run `corepack pnpm db:verify` and `corepack pnpm test:integration` only with an owned disposable Docker PostgreSQL fixture. Follow with build, bundle checks and the existing isolated Playwright acceptance jobs where available. Never install real provider keys to satisfy a test. Do not run a production readiness check from the task.

### Required negative cases

| Case | Expected result |
|---|---|
| Wrong target, altered checksum, gap, partial objects, or extra migration | Reject the release plan. Check the complete manifest independently of the release-specific generator, which handles only its first 32 inputs. |
| Inject a failure before 0032 in a throwaway fixture | Original 0029 ledger and seeded data remain unchanged. No 0030/0031 objects survive. |
| Successful fixture upgrade followed by a second attempt | Exact 0032, empty issue list, unchanged earlier rows and no duplicate journal entries. |
| Missing trigger, disabled RLS or excessive UPDATE grant | Contract fails. Test the pending-index definition on native PG16 and PG18 where available. Review equivalent formatting differences before changing the contract. |
| Notice succeeds but settlement fails, or recovery fails | No orphan notice or false success. A failed recovery aborts the page. |
| Wrong tenant, stale revision, or simulated database error | Deny before a foreign write, preserve the conflict response, and keep raw messages and identities out of logs. |

If an automated case is missing, add a focused fixture regression test with the patch. A local test pass never grants permission to touch a hosted service.
