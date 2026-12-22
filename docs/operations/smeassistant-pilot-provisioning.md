# SMEAssistant-Pilot Provider Provisioning Checklist

## Purpose

Create a dedicated OpenCode service identity for the clean-room Owner Studio pilot without using the legacy provider key or running inference.

This runbook creates durable credentials and changes provider policy. A person with owner or admin access must complete the provider re-authentication prompt when requested.

## Fixed Values

| Setting | Required value |
| --- | --- |
| OpenCode workspace | `Personal` |
| Service account | `SMEAssistant-Pilot` |
| Credential name | `SMEAssistant-Pilot Preview` |
| Key expiry | `30 days` |
| Key permissions | `Models only` |
| Provider model | `DeepSeek V4.1 Flash 1017` |
| Application model ID | `deepseek-v4.1-flash` |
| Provider policy budget | `US$1.00` monthly |
| Application reservation | `US$0.05` per attempt |
| Maximum attempts | `20` |
| Use balance | Off |
| Automatic top-up | Off |
| Vercel environment | Preview only |
| Vercel branch | `codex/studio-reliability-pilot` |

## Important Accounting Boundary

OpenCode’s provider budget policy covers paid Console spend. Included Go-plan usage does not count toward a dollar budget policy. The authoritative attempt limit for this pilot is the application’s non-renewing US$1 reservation ledger at five cents per attempt, capped at 20 attempts.

The provider policy and service-account controls provide a separate model, identity and paid-overflow boundary. Turn **Use balance** off so Go blocks when its included allowance is exhausted.

## Preconditions

- Task 1 records the legacy UAT operation as quarantined.
- The legacy production UAT key remains unused.
- Production AI remains paused.
- OpenCode Console is open in the `Personal` workspace.
- Vercel is linked to project `prj_Hbox4o4NhM3p0yxRxmY8Xq1mjtb5`.
- The current branch is `codex/studio-reliability-pilot`.
- No API key is written to a repository file, shell command, screenshot or chat message.

## 1. Create the Service Account

1. Open **OpenCode Console → Personal → Settings → Service accounts**.
2. Select **Add**.
3. Complete provider re-authentication if the re-authentication dialog appears.
4. Set the service-account name to exactly `SMEAssistant-Pilot`.
5. Confirm no existing service account has that name.
6. Save the service account.

### Visual validation

- The service-accounts list contains `SMEAssistant-Pilot`.
- The new account shows `0 credentials` immediately after creation.
- The account shows `Any IP`.
- The audit page records one service-account creation event operated by `willylai@kinnso.ai`.
- No model request appears in Activity.

## 2. Create the Scoped API Key

1. Open `SMEAssistant-Pilot`.
2. Under **Credentials**, select **Add credential** or **Add API Key**.
3. Set **Key name** to `SMEAssistant-Pilot Preview`.
4. Set **Expiration** to `30 days`.
5. Set **Permissions** to `Models only`.
6. Select **Create**.
7. Copy the full key immediately. It is shown only once.
8. Load it directly into the Vercel Preview variable below. Do not paste it into the conversation or place it in shell history.

### Scope rationale

`Models only` permits listing and requesting models. It excludes Usage, Budgets, Providers, Billing, Workspace settings and all management writes. The service account’s model policy then narrows requests to the approved pilot model.

## 3. Keep IP Restrictions Unset

On the service-account page, leave **IP restrictions** unset and showing `Any IP`.

Vercel Functions use dynamic outbound addresses. An IP allowlist would make the preview unreliable. The key must instead remain branch-scoped and sensitive in Vercel.

## 4. Create the Provider Policy

1. Open **Controls → Add policy**.
2. Set **Applies to** to **These service accounts**.
3. Select only `SMEAssistant-Pilot`.
4. Add a **Budget** rule with these values:
   - Provider: `OpenCode`
   - Basis: `All spend`
   - Period: `Monthly`
   - Amount: `US$1.00`
   - Limit scope: each selected service account
5. Add a **Model access** rule and allow only `DeepSeek V4.1 Flash 1017`.
6. Save the policy.

### Visual validation

- Policy title reports `SMEAssistant-Pilot` with a `US$1.00` monthly cap.
- The target count says it applies to one service account.
- The budget condition says **All spend** and **Monthly**.
- The model-access rule lists only `DeepSeek V4.1 Flash 1017`.
- The existing `BuyerOS-Pilot` policy remains unchanged.
- The audit page records one policy creation and one budget-rule creation.

## 5. Disable Provider Overflow

1. Open **Go**.
2. Confirm **Use balance** is off.
3. Confirm automatic top-up is off in Billing.
4. Confirm no alternative paid model is enabled for `SMEAssistant-Pilot`.

### Visual validation

- Go reports **Use balance: Off**.
- The service account’s model access lists only the approved model.
- Billing shows no automatic top-up enabled for the clean-room setup.

## 6. Install the Key in Vercel Preview Only

Use the Vercel dashboard or interactive CLI. Never pass the key with `--value` because that can place it in shell history.

Variable names:

| Variable | Value | Scope |
| --- | --- | --- |
| `OPENCODE_API_KEY` | new service-account key | Preview, branch `codex/studio-reliability-pilot` |
| `LLM_BASE_URL` | `https://opencode.ai/inference/go/v1` | Preview, branch `codex/studio-reliability-pilot` |
| `LLM_MODEL` | `deepseek-v4.1-flash` | Preview, branch `codex/studio-reliability-pilot` |

Steps:

1. Open the Vercel project environment settings.
2. Add a branch-specific Preview override for `OPENCODE_API_KEY`.
3. Mark it **Sensitive**.
4. Add branch-specific Preview values for `LLM_BASE_URL` and `LLM_MODEL`.
5. Do not add the key to Production, Development or another Preview branch.
6. Keep `AI_DRAFTS_PAUSED=true` during provisioning.
7. Do not add `STUDIO_PREVIEW_AI_BUDGET_ID` until Task 3.

### Visual validation

- `OPENCODE_API_KEY` shows `Preview (codex/studio-reliability-pilot)` and a current timestamp.
- The new value overrides the inherited Production-and-Preview entry for this branch.
- Production shows its previous timestamp.
- Development has no new key.
- Other Preview branches have no new key.
- No repository diff contains an `oc_sk_` value.

## 7. Verify Without Inference

Run only the model-list endpoint with the new branch-scoped Preview environment loaded. Do not send a chat completion, response request or any prompt.

```powershell
vercel env run --environment preview --git-branch codex/studio-reliability-pilot -- `
  node -e "fetch('https://opencode.ai/inference/go/v1/models',{headers:{Authorization:'Bearer '+process.env.OPENCODE_API_KEY}}).then(async r=>{const b=await r.text();console.log(JSON.stringify({status:r.status,hasModel:b.includes('deepseek-v4.1-flash'),bytes:b.length}))})"
```

Expected:

```text
status=200 hasModel=true bytes>0
```

The exact byte count is informational. The required assertions are status `200` and `hasModel: true`.

### Provider attribution check

1. Open **Activity → Logs**.
2. Filter to **API**.
3. Find the `GET /inference/go/v1/models` request.
4. Confirm the user label is `SMEAssistant-Pilot`.
5. Open the request and record its request ID and key prefix.
6. Filter to **Inference** and confirm there is no clean-room inference request yet.
7. Open **Activity → Usage** for `SMEAssistant-Pilot`.
8. Confirm inference requests are `0`, tokens are `0` and cost is `US$0`.

## 8. Isolation Checks

- Compare a SHA-256 fingerprint of the new Preview key with the legacy Preview key. Expected: different fingerprints. Print only the first 12 hexadecimal characters.
- Confirm the key’s displayed prefix matches the credential listed under `SMEAssistant-Pilot`.
- Confirm the key is absent from `NEXT_PUBLIC_*`.
- Confirm `OPENCODE_API_KEY` is referenced only in server code.
- Confirm no key exists in Git, Next build output, browser local storage, cookies or client source maps.
- Confirm the model-list request appears under `SMEAssistant-Pilot`, not `KinnsoOS`, `BuyerOS-Pilot`, `Codex` or a member identity.
- Confirm the legacy UAT run and its provider identity remain unchanged.

## 9. Record the Private Result

Store outside Git:

- service-account name and provider service-account ID
- key prefix and SHA-256 fingerprint
- expiration date
- policy ID, monthly limit and model access
- Vercel variable scope and update timestamp
- non-inference request ID
- audit-event timestamps
- verifier and time

Never record the complete key or a screenshot containing the key.

## Stop Conditions

Stop before Task 3 if:

- the service account is not `SMEAssistant-Pilot`
- more than one key is issued
- the key has Full access, Custom or Read only permissions
- the key expiry is Never or longer than 30 days
- the key appears in Production, Development or another branch
- another model remains allowed
- Use balance or automatic top-up is on
- the model-list request is `401`, `402`, `403` or `429`
- the request is attributed to the wrong identity
- an inference request is created during provisioning
- legacy UAT data appears in the clean-room usage page

## Rollback

1. Revoke `SMEAssistant-Pilot Preview` in OpenCode.
2. Remove the branch-specific Vercel Preview variables.
3. Keep `AI_DRAFTS_PAUSED=true`.
4. Redeploy Preview and confirm generation remains paused.
5. Leave the legacy UAT incident quarantined.

## Pilot AI attribution baseline and rollback (16 December 2026)

The protected Preview now requires every AI request to be durable and attributable before the next request can run. This section is performed only during an explicitly approved Preview handoff and never authorizes inference.

1. Keep `AI_DRAFTS_PAUSED=true` and verify the serving Preview is paused before reading or writing readiness data. No non-inference model-list check is needed for this step.
2. Verify the Preview deployment is the exact `codex/studio-reliability-pilot` revision, `VERCEL_ENV` is Preview, `STUDIO_PREVIEW_AI_BUDGET_ID` is present, the model and base URL match `deepseek-v4.1-flash` and `https://opencode.ai/inference/go/v1`, and `STUDIO_CAMPAIGN_WORKSPACE_IDS` contains only the approved practice workspace UUIDs.
3. In the isolated database, inspect the existing `rate_limit_buckets` row for `studio-preview-ai:<budget-id>` and the existing rehearsal evidence. Record the verified current count and evidence digest privately. Do not reset or create the row by this feature.
4. After the private review, with `AI_DRAFTS_PAUSED=true` set in the operator process, run `pnpm ops:pilot-ai-baseline -- --budget-id <id> --expected-count <0-20> --evidence-digest <64-hex> --operator-code <restricted-ref>` with the isolated database URL in `DATABASE_URL`. The command records the single baseline and refuses an unconfirmed pause, missing bucket, count mismatch, existing baseline or existing attempts. It prints only a redacted digest prefix, count and result.
5. Verify `AI_DRAFTS_PAUSED=true` remains in effect, the counter count is unchanged by the baseline check because the baseline is not a reservation, and no `pilot.ai_reserved`, `pilot.ai_settled` or `pilot.ai_hold` row exists from this step.
6. For rollback, pause AI first and verify the pause on the serving Preview. Preserve the baseline, counter and ledger records. Never reset them or restore an older code path as a way to resume.
7. Keep the `503` `ai_accounting_pending` notice localized and non-retryable. Do not expose provider references or raw errors to owners.
