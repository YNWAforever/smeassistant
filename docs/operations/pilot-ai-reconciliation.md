# Pilot AI reconciliation

This operator workflow resolves one pending or `unknown` Preview pilot slot from attributable provider evidence. It never calls a model, changes a provider key, resets the budget, edits raw usage or writes to Production. Keep the hosted AI switch paused while reviewing or applying evidence.

## Evidence standard

Obtain one of these records directly from OpenCode:

- **Provider usage export** for an executed request: exact provider request ID, OpenCode session, approved model, input and output token counts. At least one token count must be positive.
- **Explicit provider rejection confirmation**: the named request was refused before inference or usage, with zero input and zero output tokens. An HTTP error, timeout, aggregate account change or elapsed time alone is not a zero-usage confirmation.

Retain the original provider record in the restricted incident folder. Its SHA-256 digest goes into the signed statement as `evidenceSha256`. Never copy credentials, prompts, model replies or customer data into the statement.

## Signed statement

Use the approved offline Ed25519 signing authority. The public key remains pinned in the operator runner. The private key never enters the app, repository or database.

```json
{
  "version": 1,
  "budgetDigest": "<64 lowercase hex characters>",
  "slot": 6,
  "attemptId": "<reserved attempt UUID>",
  "workspaceId": "<reserved workspace UUID>",
  "providerSessionId": "<reserved OpenCode session UUID>",
  "operatorId": "<allowlisted operator app_users UUID>",
  "provider": "opencode",
  "model": "deepseek-v4.1-flash",
  "issuedAt": "2026-12-16T15:04:00.000Z",
  "evidenceSha256": "<64 lowercase hex digest of retained provider record>",
  "evidenceSource": "provider_usage_export",
  "disposition": "reported",
  "providerRequestId": "<provider request ID from the retained record>",
  "inputTokens": 42,
  "outputTokens": 11
}
```

`disposition` is `reported` for a measured usage export. For explicit zero-usage rejection, use `disposition: "rejected_unbilled"`, `evidenceSource: "provider_rejection_confirmation"` and both token counts `0`. Omit `providerRequestId` only when the provider confirmation has no request ID.

`issuedAt` must be canonical UTC ISO-8601, no earlier than the reservation and no older than 24 hours when verified. Statement fields are a strict allowlist. Sign the exact UTF-8 payload bytes and retain the detached signature in base64 in the restricted incident folder.

## Run the operator command

Use a restricted administrator runner with its own connection string. Keep `AI_DRAFTS_PAUSED=true` in that process. Required environment:

```text
AI_DRAFTS_PAUSED=true
PILOT_AI_RECONCILE_DATABASE_URL=<isolated Preview database connection>
STUDIO_PREVIEW_AI_BUDGET_ID=<approved budget identifier>
PILOT_AI_RECONCILE_OPERATOR_ID=<pinned operator UUID>
PILOT_AI_RECONCILE_PUBLIC_KEY_FILE=<path to approved Ed25519 public PEM>
OPERATOR_EMAILS=<comma-separated operator allowlist>
```

Confirm the database target and budget independently before running. Do not take these values from an incident attachment.

```text
pnpm ops:pilot-ai-reconcile --statement <statement.json> --signature <signature.bin>
```

The default is a dry run. It verifies the signature and evidence timing, locks the budget, checks the current ledger and prints the proposed outcome without writing. Review the slot, disposition, token counts and next slot. Only then rerun the same command with `--apply`.

## Write and idempotence

Application runs in one short transaction. It checks the pinned operator against `app_users` and `OPERATOR_EMAILS`, locks the budget counter and revalidates history. A successful apply appends `pilot.ai_reconciled` with the operator, exact evidence digest, statement digest, disposition and token counts. It leaves `pilot.ai_reserved` and the original `pilot.ai_settled` row unchanged.

The effective ledger recognises the verified resolution only for the matching reservation. Known raw request IDs or token counts must match exactly. A reported usage resolution requires a request ID. A zero-usage rejection requires `provider_rejection_confirmation`. Already-settled reported or rejected rows cannot be reconciled again.

Replaying the exact signed statement returns `already_reconciled` without another row. A different statement for the same slot, or reuse of an evidence digest for another slot or budget, is rejected. Applying a conflicting or reused signed statement appends `pilot.ai_hold`, which keeps all further dispatch blocked.

After applying, read the ledger and provider evidence back independently. A successful reconciliation can make the affected pilot unblocked, but the hosted AI pause stays on until a separate bounded live approval is recorded.
