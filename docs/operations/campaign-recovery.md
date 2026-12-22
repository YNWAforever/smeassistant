# Guided campaign recovery

**When a request fails and usage is unconfirmed, stop new generation for that task and hold pilot enrolment.** The owner can check status and open saved work. A refresh reads the recorded result. It never sends the AI request again. Leave delivery allowances and posting reports alone.

## Triage without writing

1. Sign in as an authorized operator at `/{locale}/ops/campaigns`. The dashboard aggregates retained campaign runs across workspaces. Its latency is the 95th percentile of timed runs. Costs are estimates from configured model rates. Unknown usage has no final cost. A known subtotal can coexist with an unresolved attempt.
2. From the restricted incident record, bind the workspace and run UUIDs as parameters to the read-only query below. Keep identifiers and results private. A submitted brief and saved text are unnecessary.
3. Wait for late provider observations and check again. A known result already recorded takes precedence. Never rerun generation as a way to check status.
4. Obtain an attributable usage statement from the provider or explicit confirmation that the request was rejected without charge. An outage, missing invoice line, HTTP error, aggregate usage change or elapsed time alone cannot settle an attempt.

```sql
SELECT r.workspace_id, r.id AS run_id, r.state, r.finished_at,
       r.input #>> '{provider_usage,status}' AS usage_status,
       a.key AS attempt_id, a.value->>'startedAt' AS started_at,
       a.value->>'model' AS model, a.value->>'state' AS attempt_state,
       a.value->>'provider' AS provider, a.value->>'sessionId' AS provider_session,
       a.value->>'providerRequestId' AS provider_request_id
FROM action_runs r
CROSS JOIN LATERAL jsonb_each(r.input #> '{provider_usage,attempts}') a
WHERE r.workspace_id = $1 AND r.id = $2 AND r.input ? 'campaign'
  AND r.agent_key = 'promotion_copy'
ORDER BY a.value->>'sequence';
```

## Authorize a verified result

Use a controlled operator environment. The command is offline from the model and only connects to the designated database. It accepts a signed operator attestation of independently checked evidence. The signature proves the operator's approval. The operator must check the original provider record, its account and model and the exact attempt. Keep the original record and signature in the restricted incident file outside the repo. Do not copy provider keys, customer data or prompts into the statement.

- If a provider request ID exists, match it exactly. When it is absent, only a single-attempt OpenCode Go session on the pilot model qualifies. The provider must identify the session by the exact run UUID used by the app as `x-opencode-session`. The existing reservation must also record the OpenCode provider and matching session. Historical rows without this provenance cannot be recovered by session alone. A timestamp match is insufficient. If the provider cannot confirm this, keep the block.
- Only a finished campaign with missing token counts is eligible. Partial measurements must match every known count and disposition. Conflicting counts, ambiguous attempts and completed settlements are refused. The tool never overwrites known measurements.
- Create a UTF-8 JSON statement with the keys below. Replace placeholders with the receipt values, use the exact ISO UTC start time, and sign within 24 hours of use. `issuedAt` must be at or after run completion. Use the SHA-256 digest of the individual provider record, in lowercase hex. Preserve the statement bytes exactly after signing.
- For measured usage use `reported` and the actual nonnegative integer counts. Use `rejected_unbilled` with two zero counts only on explicit provider confirmation of rejection with no cost.

```json
{
  "version": 1,
  "workspaceId": "<workspace UUID>",
  "runId": "<run UUID>",
  "attemptId": "<attempt UUID>",
  "operatorId": "<allowlisted operator app_users UUID>",
  "model": "deepseek-v4.1-flash",
  "startedAt": "<exact recorded UTC time>",
  "issuedAt": "<UTC signature time>",
  "evidenceSha256": "<digest of the individual record>",
  "match": { "source": "request", "id": "<exact provider request ID>" },
  "disposition": "reported",
  "inputTokens": 125,
  "outputTokens": 38
}
```

For a confirmed single-attempt session without a request ID, replace the match with `{"source":"opencode_session","id":"<run UUID>"}`. All example counts are illustrative. Use the organization's approved Ed25519 signer to produce a detached binary signature of the exact statement. Keep private signing material outside the app and operator workstation. The command never creates keys.

## Check and apply

Provision the operator runner with `CAMPAIGN_RECOVERY_DATABASE_URL`, `OPERATOR_EMAILS`, `CAMPAIGN_RECOVERY_OPERATOR_ID` and `CAMPAIGN_RECOVERY_PUBLIC_KEY_FILE` (pinned Ed25519 SPKI public PEM for that operator). Restrict runner configuration to administrators. Never take the verifier key, operator allowlist or database target from an incident attachment. Use the deployment's cost rates. Confirm the target and branch independently.

```sh
pnpm ops:campaign-recovery /restricted/statement.json /restricted/signature.bin
```

The default transaction is read-only. Review the proposed run state and estimate. Apply only after the independent evidence and approval checks have passed for this exact incident.

```sh
pnpm ops:campaign-recovery /restricted/statement.json /restricted/signature.bin --apply
```

The write locks the campaign and run, validates the evidence again against current state and records `run.usage_reconciled` with the operator, attempt, disposition and statement digest. Accounting and the audit insert commit together. The unique evidence digest prevents reusing one receipt. An ambiguous connection failure requires a read-back before any other action.

Repeat the query and verify the event, run totals, previous versions, delivery allowance and posting reports. The failed run remains failed. An owner can choose a new attempt only after all usage for the action is resolved and normal permissions and offer checks pass. Confirm there was no new model request, version, delivery or publication from recovery. Close the incident only after checking the remaining [pilot gates](../integration/DEPLOY.md).
