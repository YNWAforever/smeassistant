# Proposed implementation notes

All names and paths in this file are proposals unless explicitly identified as existing. Check for an existing equivalent before adding anything.

## Responsibility and storage

| Record | Fields or invariant |
|---|---|
| Installation policy | Internal installation id, environment, workspace, permitted branch set, the mock provider identity reference, allowed skill revision and field mapping, stable output key, ceiling, enabled flag, revocation and expiry. No secret in a read model. |
| Release | Immutable actor and payer approvals, installation, exact request fingerprint, credit quote, maximum spend, allowed egress and purpose, expiry, offer and brand revisions, base version, locale, disclosure version, request ID. A change requires fresh consent. |
| AIP job | Local UUID, scope, actor, release, state, submission fence, protected provider reference, attempt times, next check, actual credit status, retained reservation, sanitised reason and audit timestamps. Enforce unique release consumption and unique installation + provider reference when present. |
| Campaign bundle | Reuse immutable output version, asset ID and digest of the rendered bytes, caption and alt text, offer and brand revision, location, market, CTA and template revision. A changed item creates a new version. Preserve the reviewed bytes, never reconstruct them from a mutable asset on export. |
| Campaign observation | Separate from scoring. Key on provider connection generation, branch, campaign version, placement, metric and window. Keep nullable value, coverage, evidence basis and observation time. For events enforce unique channel installation + source event and a separate conversation-level count. |

Keep the authoritative charge in the mock provider. Maintain a local reservation for exposure and reconciliation. Never infer a charge from balance deltas that can include other activity. If no reliable cost record exists, leave usage pending. Reconcile expiry and cancellations even if no draft is delivered.

## Private API outline

Use existing Kinnso session, role, location, rate and feature checks. Derive the workspace, actor, offer and destination from authorised server records. Reject extra fields. Owner decisions occur in Kinnso.

| Proposed method and path | Purpose |
|---|---|
| POST `/api/studio/conversations/[conversationId]/artwork/quote` | Accept base version, expected offer revision and style enums. Return exact fields for consent, expiry and a quote reference. In the first build use fixtures only. |
| POST `/api/studio/conversations/[conversationId]/artwork/jobs` | Require a fresh release bound to the quote, selected branch, request ID and payer evidence. Same request and fingerprint returns original job. Different fingerprint returns conflict. |
| GET `/api/studio/artwork/jobs/[jobId]` | Read local status only. Never expose provider token, charge account, raw output or signed URL. |
| POST `/api/studio/artwork/jobs/[jobId]/check` | Authenticated, rate-limited and bounded status refresh. No submission capability. Unavailable without a known token. |
| Existing POST `/api/versions/[versionId]/approve` | Reuse the existing mutation boundary after adding the artwork binding and current checks. Ensure other approval and export paths enforce the same tests. |

## Reconciliation

1. Atomically claim the release and reserve its limit. Block duplicate request IDs with incompatible input and any concurrent job against the same active release. Keep external I/O outside database transactions.
2. Fence the dispatch before sending. If execution may have happened, hold the reservation and never automatically replay a stale dispatch. Assume a mock submission may be accepted before acknowledgement. A local lock alone cannot ensure exactly-once execution.
3. Save a confirmed provider history token under the submitting identity. Recheck the actor before exposing a result. Recheck authority separately for operational reconciliation. Stop polling on terminal failure or a bounded deadline. Never release funds solely because a result was lost.

4. Require a separately verified outcome before starting a fresh attempt. Test with synthetic status records.
5. Rollback disables new jobs and preserves local layouts, history and outstanding reconciliation.

## Synthetic transport

In the example, `fixture-background` accepts `preset`, `palette` and `aspectRatio`. The response uses an opaque `task` and synthetic statuses `queued`, `running` and `done`. Any real integration would require a separately reviewed contract. The test payer label, prices and simulated data represent no actual provider or pricing.

The examples assume trusted server records and immutable identifiers. They do not implement OAuth, networking, real image validation, database concurrency or a payment system. Port the relevant behaviour to Kinnso and verify those boundaries with isolated tests.
