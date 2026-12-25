# Kinnso OS · Codex handover

Use this folder to continue development in **YNWAforever/smeassistant**. The materials are based on [8fbc5689](https://github.com/YNWAforever/smeassistant/commit/8fbc56891c8f1630e70386d02d99e6dbf7fe145f). This change adds documentation and the original test kit only.

## Start in Codex

Open the repository on the branch `codex/kinnso-handover-20261226` and send the following instruction.

> Read `docs/implementation/kinnso-os-handover-2026-12-26/Kinnso_OS_Codex_Prompt.md` and follow it. Use the adjacent ZIP as your handover pack. Extract it into a fresh temporary directory outside this checkout, read START_HERE.md and run the pack checker. Start B01 with the Instagram Highlights failure regression, then work through B10 locally. Preserve existing changes. Keep hosted services, scheduled execution and publication off. Report tested and blocked items separately.

## Files

- [Original handover ZIP](Kinnso_OS_Codex_Handover.zip) contains the 26 files, including the original audit, historical probes, work orders, acceptance cases and evidence template.
- [Implementation plan](Kinnso_OS_Implementation_Plan.md) combines the plan, engineering specifications, owner interface copy and verification runbook for reading on GitHub.
- [Master prompt](Kinnso_OS_Codex_Prompt.md) defines the implementation scope, local execution boundaries and completion requirements.

## Verification

The archive is 152,172 bytes. Its SHA-256 is `4aab510ffb0b787ac2bd8f2e03ac0df0e5e609820597180b47615efebc5b35bb`.

From the extracted folder, run `node qa/verify.mjs` with Node 24. It checks the handover structure and links 10 batches, 47 local cases, 14 verification gates and 15 historical reproductions. The application checks start untested. The archived probes reproduce pre-fix behaviour. Keep the results file outside the application checkout and use `qa/RUNBOOK.md` for the actual acceptance procedure.
