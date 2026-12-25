# Kinnso OS · Campaign pilot

**26 December 2026 · Public implementation plan · Offline only**

A busy shop owner should be able to ask what to do this week, prepare one accurate campaign, review the final artwork and see what evidence exists after export. Test a local template first. Keep the optional AIP renderer behind a mock adapter. This edition intentionally excludes private platform configurations, workflow exports and provider-specific contracts.

## Two journeys to test

| Step | Hong Kong café | Taipei salon |
|---|---|---|
| Scan | Ask 「今個星期，太子店最值得做邊一件事？」 | Ask 「這週大安店要優先做什麼？」 |
| Act | Select a confirmed HK$68 dine-in lunch offer for 4–8 January 2027. | Select a confirmed NT$680 wash and cut for 4–8 January 2027 by appointment. |
| Approve | Check the caption, terms and WhatsApp code LUNCH68 in the final preview. | Check the caption, terms and LINE code HAIR680 in the final preview. |
| Prove | Show the export receipt and whether use was reported or verified. | Separate enquiries from bookings. Missing coverage stays unknown. |

The examples are fictional. The English example uses the same HK offer. Changing language must never change the merchant, currency, offer or branch.

## Design boundaries

### A · A read-only branch assistant

Start with the existing Kinnso MCP tools in `lib/mcp/server.ts`. Use `weekly_brief` for the recommended task. Add `shop_summary` for scan freshness or coverage. `open_tasks`, `what_changed` and `shop_facts` answer specific follow-ups. Require explicit location and language in the client, including for managers of several shops. Check authorisation on every call. Preserve observed date, source, unknowns, limitations, demo state and untrusted-text markers. Scope the destination link to the same workspace and reauthorise on arrival. Show no more than one primary action.

Keep this reader separate from the optional outbound mock renderer. The read client cannot execute jobs, approve campaigns or send messages. No new MCP write tool is needed.

### B · Local campaign in Studio

Reuse `lib/studio/campaign.ts`, `campaign-command.ts` and the campaign cohort guard. Load a confirmed, current, in-scope offer with the expected revision and market currency. Reuse existing campaign copy through local fixtures. Provide a 4∶5 template with deterministic typesetting, alternative text and a channel-specific enquiry code. Keep owner facts, contact details, prices, photos and customer messages inside the workspace.

### C · Optional mock artwork

Implement one server-only simulated render and a manual status check. Allow only a preset, palette and aspect ratio. Require explicit approval of the input, test payer and simulated quote. Keep every provider binding empty and every live flag off. Validate one synthetic background. Reject additional instructions or unexpected output. A lost acknowledgement leaves the original reservation unresolved. An owner can still use the local layout. See CONTRACT.md for the proposed state and API design.

### D · Exact approval and proof

Bind immutable rendered bytes, caption, alternative text, CTA, location, offer and brand revision to one version. Recheck current rights, scope and offer at approval and export. Review both manual and bulk paths. Changing the price or artwork requires another version and review. Keep export, owner report, verified publication, enquiry and confirmed booking as separate observations. A missing metric is unknown. Never adjust scan scores using creative predictions or campaign activity.

## Development sequence

| Stage | Output | Completion evidence |
|---|---|---|
| First | Authorised weekly brief with one link | Run AIP-A01 to AIP-A04. Include revoked access, multiple locations and partial evidence. |
| Next | Template and local preview | Run AIP-B01 to AIP-B03. Check all three languages on a phone and desktop. |
| Then | Mock-only render job and reconciliation | Run AIP-C01 to AIP-C09. Prove one dispatch under concurrent requests and no retry on ambiguity. |
| Last | Approval, export receipt and proof view | Run AIP-D01 to AIP-D07. Prove revision safety, evidence separation and rollback. |

The skill list describes eight possible capabilities. Only the first four are in scope for this pilot. Defer print, research, creative review and inbox integrations. For a later separately authorised trial, compare active time to approved export, repeat use, confirmed use and cost per used creative with the local template. No business or revenue results are claimed here.

## Verification scope

Run the two Node test files in the extracted kit. Record Kinnso application tests separately. Use local synthetic fixtures, isolated databases and mocked services only. Report any unavailable prerequisites. Leave production, deployment, scheduled tasks, provider access and billing unchanged.
