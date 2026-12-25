# Kinnso OS · AIP campaign pilot

**Public handover · 26 December 2026**

Use the `codex/kinnso-aip-handover-20261226` branch of `YNWAforever/smeassistant`. This pack is self-contained for local work. It builds on handover commit `a417b4d`. That commit contains the earlier B01–B10 instructions. Separate local implementation changes are not part of this upload.

## Start in Codex

> Read `docs/implementation/kinnso-aip-handover-2026-12-26/CODEX_START.md` and follow it. Extract the adjacent public ZIP outside the checkout, run its two Node test files, then implement and test slices A–D locally in order. Start with the branch-specific read-only weekly brief. Use synthetic fixtures and the mock renderer only. Preserve existing changes and report application tests separately from kit tests. No live services, spending, publishing, deployment, production data, push or merge.

## Contents

- [Codex work order](CODEX_START.md) covers scope and safety boundaries.
- [Integration plan](Kinnso_AIP_Integration_Plan.md) covers the HK and TW examples and engineering sequence.
- [Proposed contract](CONTRACT.md) covers storage, job recovery and approval.
- [Acceptance matrix](acceptance.csv) contains 23 application cases. These remain to be verified in Kinnso.
- [Proposed skills](skills.json) lists eight capabilities. All live bindings are off.
- [Public ZIP](Kinnso_AIP_Codex_Kit_Public.zip) includes the offline walkthrough, four example and test modules, synthetic test output and the documents above.

The ZIP excludes private service links, workflow implementations, platform credentials and live tool mappings. The HTML demo simulates both rendering and export. It uses no customer data.

## Archive verification

SHA-256 `a1f9f731a0f15cfec13bb793cbf74c6b66a040e8823e04a534eab14dca266167`

Extract to a fresh folder outside the checkout. With Node 24 run `node --test brief.test.mjs pilot.test.mjs` in that folder. Expect 15 passing example tests. No install is required.
