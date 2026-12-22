# Owner Studio Clean-Room Pilot and Integration Design

## Status

Approved for implementation planning on 14 December 2026. This supersedes the provider-boundary portion of the earlier eight-owner pilot design. It does not approve creating provider credentials, enabling production generation or enrolling owners.

## Decision

The unresolved production UAT run is quarantined. Its unknown usage is never treated as zero and it is excluded from the clean-room pilot's provider attribution. No support request, retry or settlement is required to isolate the new pilot.

The clean-room pilot uses a dedicated OpenCode service-account identity named `SMEAssistant-Pilot`, its own API key, a non-renewing application allowance of US$1 and at most 20 attempts. Every new attempt must produce a durable provider request ID and a known settlement before another attempt may run.

## Goals

- Keep the legacy unresolved operation isolated and auditable.
- Prove a clean provider boundary with attributable request records.
- Run the HK and Taiwan first wave before releasing the remaining six owners.
- Apply the existing guided-promotion study thresholds.
- Select one KinnsoOS identity and workspace-context integration slice after the two-owner wave.

## Non-goals

- Settle the legacy UAT run from absence, timestamps or aggregate account usage.
- Retry or contact OpenCode support about the legacy run.
- Add external business-data, skills, MCP, Grok or Meta Muse integrations in this milestone.
- Publish automatically, message customers or enable automatic top-up.
- Treat the eight-owner sample as evidence of incremental profit or global demand.

## Provider Boundary

The new pilot requires all of the following:

- service account `SMEAssistant-Pilot`
- one 30-day, Models-only API key scoped to that service account
- key stored only in Vercel Preview during rehearsal and in the later approved pilot target
- no automatic top-up
- application budget identifier dedicated to the clean-room pilot
- US$1 non-renewing budget with five-cent per-attempt reservations
- maximum 20 attempts
- model `deepseek-v4.1-flash`
- service-account model access restricted to DeepSeek V4.1 Flash 1017
- durable provider request ID recorded for every dispatched attempt
- immediate pause when request attribution, usage or settlement is unknown

The US$1 application reservation is the hard attempt boundary. OpenCode's dollar policy does not count included Go-plan usage, so **Use balance** must stay off and the service account must be restricted to the approved model.

The legacy key and legacy UAT operation remain outside this boundary.

## Release Gates

1. Verify the legacy run remains failed, unknown and quarantined.
2. Verify Eldage remains draft and unconfirmed.
3. Create and validate the dedicated provider identity.
4. Run one generation and one revision per market within the US$1 allowance.
5. Complete hosted revocation and physical-device input checks.
6. Confirm production generation remains off outside approved pilot sessions.

Any missing provider request ID, unavailable budget counter, exhausted allowance, duplicate charge or unknown settlement stops the new pilot.

## Study Sequence

Enrol HK-01 and TW-02 first using the existing consent, balanced test order, workbook and two-cycle observation procedure.

After both sessions, review:

- provider attribution and spend
- factual accuracy and wrong-shop safety
- phone and Chinese-input behavior
- approval, delivery and posting-report accounting
- guided-versus-ordinary time to usable copy
- owner decisions and support needs

Release the remaining six owners only after this wave gate.

## KinnsoOS Slice

After the two-owner wave, design one reversible identity and context integration. It may share:

- authenticated KinnsoOS identity
- workspace and location context
- confirmed offer context
- approved Studio versions and results

It may not add external writes, skills, MCP actions or new data sources. It requires explicit owner confirmation, source and audit provenance, server-side scope checks and a kill switch.

## Completion

This milestone completes when the legacy incident is quarantined, the clean provider boundary passes rehearsal, the eight-owner study has a documented decision, and one approved KinnsoOS identity/context integration design exists.
