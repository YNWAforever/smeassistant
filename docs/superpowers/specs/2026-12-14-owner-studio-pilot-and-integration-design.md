# Owner Studio Eight-Owner Pilot and Integration Design

> Superseded by `2026-12-14-owner-studio-clean-room-pilot-design.md` after the legacy provider run was quarantined.

## Status

Approved for implementation planning on 14 December 2026. This design does not approve production enrolment, live model spending, publishing or starting the pilot.

## Purpose

Move the verified Owner Studio guided campaign from technical rehearsal into a two-market study with eight owner-operators. Use the study evidence to choose one tightly scoped integration slice. The intended integration themes are KinnsoOS workspace context, external business data, skills or MCP connections, and distribution through an existing personal-agent channel.

The pilot tests whether owners use the approved output, report a business outcome and return for another task. It does not establish incremental profit or global demand.

## Goals

- Close every release gate before inviting an owner.
- Run one Hong Kong owner and one Taiwan owner first.
- Expand only after a safety and usability review of the first wave.
- Keep all eight owners in the denominator, including dropouts.
- Produce a clear repeat, narrow or stop decision at the end of each market.
- Select no more than two integration themes from observed constraints.
- Prove one thin integration slice before beginning a broader integration programme.

## Non-goals

- Build an integration marketplace during the pilot.
- Publish to Instagram or Google automatically.
- Send owner content to WhatsApp, LINE or another channel automatically.
- Attribute sales, profit or incremental demand that the study cannot observe.
- Treat unknown provider usage as zero.
- Expand to shops outside the approved pilot workspaces.
- Replace the ordinary Studio comparison with a guided-only demonstration.

## Required Evidence

The existing study protocol remains authoritative for recruitment, test order, observations, workbook fields and the three decision thresholds:

| Criterion | Minimum |
| --- | ---: |
| Used the approved output and identified where | 5 of 8 |
| Reported an outcome and decided what to do next | 4 of 8 |
| Started another task without prompting | 3 of 8 |

Guided copy must reach the owner's usable state within a five-minute median. Report completion, coaching, factual corrections and failures beside that target.

## Phase 0: Release Closure

No participant may be invited until every gate passes.

### Provider evidence

The production UAT run remains failed and blocked with unknown usage. It may change state only after an attributable OpenCode usage export or explicit provider confirmation that the request was rejected without charge matches the existing run and attempt. Do not retry, infer from timestamps or settle from aggregate account usage.

### Bounded live rehearsal

After separate approval, enable the existing budgeted OpenCode Go rehearsal only in the isolated preview database. Run one generation and one revision in each market. Recheck pricing before approval. Keep the one-dollar application reservation and all ordinary spending controls active.

### Hosted access checks

Use two real accounts to exercise workspace and chat revocation while a review is open. Verify sensitive content clears, clipboard writes do not occur and fresh reads and writes fail. Keep one-member, manager-location, viewer and read-only-chat cases covered through existing fixture tests.

### Physical phones

Complete the field guide on iPhone Safari and Android Chrome with Hong Kong and Taiwan Traditional Chinese input. Cover software-keyboard composition, candidate selection, scrolling, refinement, saved-version reload and review focus.

### Release

Merge only the tested candidate. Deploy with guided campaigns restricted to the approved workspace IDs. Keep outgoing mail, billing, live scans and automatic publishing disabled unless a separate pilot decision explicitly changes one. Record the release revision and gate sign-off outside source control.

## Phase 1: First Wave

Recruit HK-01 and TW-02 under the approved consent scripts.

For each owner:

1. Confirm one genuine offer due within two weeks.
2. Collect a comparable previous promotion and baseline period.
3. Run both ordinary Studio and guided campaign in the assigned order.
4. Record time to usable copy, coaching, factual corrections and failures.
5. Approve and export one exact version using the owner's choice of copy or download.
6. Agree two follow-up windows for actual use, outcomes and repeat intent.

After both first sessions, hold a wave gate. Expand only when access, phone, model spending, commercial facts, delivery accounting and owner safety are acceptable.

## Phase 2: Remaining Owners

Recruit HK-02, HK-03, HK-04, TW-01, TW-03 and TW-04. Preserve the field guide's balanced ordinary-first and guided-first order. Complete both business cycles with every retained participant.

Keep observations and outcome records in the restricted workbook, keyed by study code and location alias. Raw chats, contacts, customer messages, credentials, signed URLs and owner text remain outside Git.

## Stop Conditions

Stop immediately on:

- wrong-shop or cross-workspace data
- a fabricated price, date, term, product or booking claim
- unauthorized access or activity
- duplicate delivery charging
- unresolved provider usage or cost
- automatic publishing or messaging
- a phone input failure that loses or submits owner text unexpectedly

Disable enrolment for the affected market, preserve saved work and reconcile the incident before resuming. A drop-out remains in the denominator.

## Decision

Proceed to the scoped integration phase only when all three study thresholds and safety gates hold. Otherwise report the observed constraint and choose a focused product correction or stop.

## Phase 3: Integration Selection

Classify pilot friction and repeat-use evidence into four themes:

| Theme | Evidence needed |
| --- | --- |
| KinnsoOS identity and context | Owners need the same workspace, offer, approval or result in both products |
| External business data | Missing or repeated booking, inventory or CRM facts block timely usable copy |
| Skills or MCP | Promotion work cannot continue without a specific external action or source |
| Personal-agent distribution | Owners want to continue through Grok, Meta Muse or another existing agent channel |

Score each theme by owner frequency, severity, market breadth, safety risk and whether it changes repeat completion. Select no more than two themes and one reversible vertical slice.

The first integration slice must:

- begin from an authenticated workspace and owner
- expose only the minimum scoped data or action
- require explicit owner confirmation before any external write
- preserve source, approval and audit provenance
- be controlled by a server-side allowlist and kill switch
- fail closed on missing identity, scope or provider usage
- prove one end-to-end owner path with the same eight-owner cohort or a smaller follow-up group

Further integrations begin only after that slice changes an agreed pilot measure or removes a demonstrated safety blocker.

## Success

A successful milestone produces:

- a release-ready, restricted production cohort
- eight completed study records or documented drop-outs
- a decision against the three existing thresholds
- a ranked integration evidence table
- one tested integration slice with an explicit expand, revise or stop decision

## Risks

- The blocked production UAT cost remains unknown and may prevent launch.
- Physical input failures can invalidate a write-capable pilot even when desktop tests pass.
- Recruitment may select owners unlike the intended global SME population.
- Owners may reuse the same content without independent repeat usage.
- Integration evidence may produce multiple themes with no single dominant constraint.
- A live model outage or provider usage ambiguity must pause work.

## Approval Boundary

This document approves planning only. Each external action remains gated by consent, owner participation, production access, model spending and release approval.
