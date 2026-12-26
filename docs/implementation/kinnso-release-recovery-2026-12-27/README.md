# Kinnso OS · Release recovery handoff

**27 December 2026 · Start with REL-00. Keep feature releases on hold until the owner runbook passes.**

This handoff is for [YNWAforever/smeassistant](https://github.com/YNWAforever/smeassistant) at [PR #233](https://github.com/YNWAforever/smeassistant/pull/233), base `5a1e247b23377e79aa3624bbd4d8cfc166b98d21`. Use the branch `codex/kinnso-release-recovery-20261227`. The only runtime configuration difference on this handoff branch excludes this exact branch from Vercel Git deployments. Leave that exclusion in place during the handoff.

| Start here | What to do |
|---|---|
| [Codex assignment](CODEX_START.md) | Run REL-00 in an isolated checkout and report evidence. |
| [Implementation plan](PLAN.md) | Scope, dependencies, estimates and acceptance criteria for REL-00, REL-01 and the next four weeks. |
| [Release owner runbook](RUNBOOK.md) | Independent release gates, recovery decisions and smoke tests. No hosted actions are authorized by this handoff. |
| [Patch](REL-00.patch) and [offline check](verify-handoff.mjs) | Candidate changes across 19 paths. They are packaged here and have not been applied to the application on this branch. |

## Local start

From a clean checkout at the handoff commit with its parent available, run the following before modifying files.

```sh
node docs/implementation/kinnso-release-recovery-2026-12-27/verify-handoff.mjs
```

On PASS follow [CODEX_START.md](CODEX_START.md). If the check fails, diagnose the input mismatch first. Never force application or stamp a migration. The check leaves the working tree untouched and makes no database or network calls.

**Evidence boundary.** [CI run 621](https://github.com/YNWAforever/smeassistant/actions/runs/51934425329) passed for the base in isolated environments. The original patch passed 224 focused tests in 10 files and a targeted typecheck in a separate local setup. A synthetic PostgreSQL 18.6 rehearsal exercised a mid-run abort, preservation of the original journal and fixture, successful completion, unchanged replay and detection of drift. A context-only redaction in this copy was verified to produce all 19 identical LF outputs against the base. These are historical results. Reproduce them under the pinned toolchain and record current outcomes separately. Full CI for the patch and hosted verification remain release gates.

This public package deliberately excludes target-specific SQL, full operational logs, production identifiers, recovery references and secret values. The operator retains these separately. Never attach them to a public issue or PR.
