import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { getPool } from '../db/client';
import { withTransaction } from '../db/transaction';
import type { AgentOutput } from '../agents';
import type { LLMUsage } from '../llm';
import type { Json, WorkflowRepository } from './workflow';
import { lockCampaignVersion } from './campaign-access';
import { exportIntentKey } from './export-receipt';
import { workflowRepository, type CreateOutputVersionInput } from './workflow';
import { workspaceReadRepository, SNAPSHOT_COLUMNS, DIFF_COLUMNS } from './workspace-read';
import { rowToSnapshot, type ScanSnapshotRow, type ScanDiffRow } from '../workspace/snapshots';
import type { ActionState } from '../domain';
import type { ActionScope, VersionScope } from '../workspace/versions';
import { bindOfferMeta } from '../workspace/offer-binding';
import { RUN_STALE_AFTER_MS } from '../workspace/run-stale';
import { REPORT_SUMMARY_RETRY_SECONDS } from '../report/executive-summary';
import { CampaignError, parseCampaignCommand } from '../studio/campaign-command';
import { admitCampaign, appendCampaignMarker, CampaignReplay, checkCampaignFinish, prepareCampaign, type RunTarget } from './studio-campaign-run';
import { beginProviderUsage, providerUsageFromInput, settleProviderUsage, type ProviderAttempt, type ProviderUsageObservation, type ProviderUsageRecord } from '../workspace/provider-usage';

type Executor = Pick<Pool | PoolClient, 'query'>;
const EXPECTED_ERRORS = new Set(['version_conflict','not_approved','allowance_exceeded','version_closed','version_not_found','invalid_decision','invalid_mode','artifact_scope_mismatch','offer_changed','offer_inactive','offer_expired']);
// Fixed SQL fragment for the actions alias `a`, shared by both scope entry points.
// A workspace-wide action can use location evidence; callers must separately
// authorize the evidence's persisted location before drafting.
const ACTION_SCOPE_PREDICATE = `(a.location_id IS NULL OR EXISTS(SELECT 1 FROM locations l WHERE l.id=a.location_id AND l.workspace_id=a.workspace_id))
 AND (a.source_snapshot_id IS NULL OR EXISTS(SELECT 1 FROM scan_snapshots s JOIN audit_jobs j ON j.id=s.job_id
  WHERE s.id=a.source_snapshot_id AND s.workspace_id=a.workspace_id AND j.workspace_id=a.workspace_id
  AND (a.location_id IS NULL OR s.location_id=a.location_id)
  AND j.location_id IS NOT DISTINCT FROM s.location_id
  AND (s.location_id IS NULL OR EXISTS(SELECT 1 FROM locations evidence_location WHERE evidence_location.id=s.location_id AND evidence_location.workspace_id=a.workspace_id))))`;
function asRecord(value: unknown): Record<string, unknown> {
 return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
/** Preserve domain failures without exposing driver messages, SQL or connection details. */
async function operation<T>(run: () => Promise<T>): Promise<T> {
 try { return await run(); }
 catch (error) {
  if (error instanceof Error && EXPECTED_ERRORS.has(error.message)) throw new Error(error.message);
  throw new Error('artifact_operation_failed');
 }
}

/** What the assistant produced, stored verbatim so the version is built from the server's copy. */
export interface AssistantDraftOutput {
 title: string;
 body: string;
 alt_text: string | null;
 acceptance_criteria: string[];
 warnings: string[];
 facts_used: string[];
}

export interface RecordAssistantDraftInput {
 actionId: string;
 workspaceId: string;
 actorId: string;
 agentKey: string;
 promptVersion: string;
 intentId: string;
 surface: string;
 locale: string;
 model: string | null;
 output: AssistantDraftOutput;
 usage: LLMUsage;
 /** Null when the gateway reported no usage; never a guessed zero. */
 costUsd: number | null;
 /** ISO-8601; the run is recorded already finished because it is. */
 finishedAt: string;
}

/**
 * An assistant draft that failed after the model ran (P3.5a): the output did
 * not parse, or the model asked for facts. Recorded so its measured cost
 * counts against the AI budget.
 */
export interface RecordAssistantDraftFailureInput {
 actionId: string;
 workspaceId: string;
 actorId: string;
 agentKey: string;
 promptVersion: string;
 intentId: string;
 surface: string;
 locale: string;
 model: string | null;
 /** no_model_output: llmComplete returned nothing; invalid_output: it returned text that did not parse. */
 reason: 'no_model_output' | 'invalid_output' | 'facts_needed' | 'unconfirmed_business_fact' | import('../llm').LLMFailureCode;
 factsNeeded: string[];
 usage: LLMUsage;
 /** Null when the gateway reported no usage; never a guessed zero. */
 costUsd: number | null;
 /** ISO-8601. */
 finishedAt: string;
}

export interface AssistantDraftRow {
 output: unknown;
 agent_key: string;
 prompt_version: string | null;
 input: unknown;
}

/**
 * Artifact persistence uses the original atomic SQL operations. A supplied
 * transaction client is used for every scope check and workflow call.
 * Routes authorize task access. Campaign mutations also pin current chat and
 * workspace access for the version's persisted origin before writing.
 */
export function artifactRepository(client?: Executor) {
 const db = () => client ?? getPool();
 async function actionScope(actionId: string): Promise<ActionScope | null> {
  return operation(async () => {
   const row=(await db().query<{id:string;workspace_id:string;location_id:string|null;campaign:boolean}>(
    `SELECT a.id,a.workspace_id,a.location_id,
      EXISTS (SELECT 1 FROM output_versions v WHERE v.action_id=a.id AND v.workspace_id=a.workspace_id
        AND v.meta ? 'campaign_run_id') AS campaign
     FROM actions a WHERE a.id=$1 AND ${ACTION_SCOPE_PREDICATE}`,[actionId])).rows[0];
   return row ? {actionId:row.id,workspaceId:row.workspace_id,locationId:row.location_id,...(row.campaign && {campaign:true as const})} : null;
  });
 }
 async function versionScope(versionId: string): Promise<VersionScope | null> {
  return operation(async () => {
   const row=(await db().query<{id:string;action_id:string;workspace_id:string;location_id:string|null;campaign:boolean;managed_review_reply:boolean}>(`SELECT v.id,v.action_id,a.workspace_id,a.location_id,v.meta->>'review_reply_mode'='managed_single' AS managed_review_reply,v.meta ? 'campaign_run_id' AS campaign FROM output_versions v
    JOIN actions a ON a.id=v.action_id AND a.workspace_id=v.workspace_id
    WHERE v.id=$1 AND ${ACTION_SCOPE_PREDICATE}
    AND (v.action_run_id IS NULL OR EXISTS(SELECT 1 FROM action_runs r WHERE r.id=v.action_run_id AND r.action_id=a.id AND r.workspace_id=a.workspace_id))`,[versionId])).rows[0];
   return row ? {versionId:row.id,actionId:row.action_id,workspaceId:row.workspace_id,locationId:row.location_id,
    ...(row.campaign && {campaign:true as const}), ...(row.managed_review_reply && {managedReviewReply:true as const})} : null;
  });
 }
 async function writeVersion<T>(scope: VersionScope | null, actor: string | null, write: (repo: WorkflowRepository, tx: Executor) => Promise<T>, transactional = false) {
  if (!scope) throw new Error('version_not_found');
  const executor = db();
  if (!scope.campaign) {
   if (transactional && 'connect' in executor && !('release' in executor)) {
    return withTransaction(tx => write(workflowRepository(tx), tx), executor as Pool);
   }
   return write(workflowRepository(executor), executor);
  }

  // Pin the offer before the action, as campaign generation does. Hold the
  // current membership and originating chat through the existing atomic RPC,
  // including the SQL fast paths for an idempotent save or delivery.
  const apply = async (tx: Executor) => {
   const locked = await tx.query(
    `SELECT a.id FROM offers o JOIN actions a ON a.workspace_id=o.workspace_id AND a.offer_id=o.id
      WHERE a.workspace_id=$1 AND a.id=$2 AND a.location_id IS NOT DISTINCT FROM $3::uuid
      FOR SHARE OF o FOR UPDATE OF a`,
    [scope.workspaceId, scope.actionId, scope.locationId],
   );
   if (!locked.rows.length || !await lockCampaignVersion(tx, scope, actor)) throw new Error('version_not_found');
   return write(workflowRepository(tx), tx);
  };
  if ('release' in executor) return apply(executor);
  if (!('connect' in executor)) throw new Error('campaign_transaction_required');
  return withTransaction(apply, executor as Pool);
 }
 async function assistantSnapshot(workspaceId: string, snapshotId: string | null, locationId: string | null) {
  return operation(async () => {
   const row=(await db().query<ScanSnapshotRow>(`SELECT ${SNAPSHOT_COLUMNS} FROM scan_snapshots s
    WHERE workspace_id=$1 AND ($2::uuid IS NULL OR id=$2) AND ($3::uuid IS NULL OR location_id=$3)
    AND EXISTS(SELECT 1 FROM audit_jobs j WHERE j.id=s.job_id AND j.workspace_id=s.workspace_id AND j.location_id IS NOT DISTINCT FROM s.location_id)
    AND (location_id IS NULL OR EXISTS(SELECT 1 FROM locations l WHERE l.id=s.location_id AND l.workspace_id=s.workspace_id))
    ORDER BY observed_at DESC,created_at DESC,id DESC LIMIT 1`,[workspaceId,snapshotId,locationId])).rows[0];
   return row ? rowToSnapshot(row) : null;
  });
 }
 return {
  actionScope,versionScope,
  assistantVersion(versionId: string, actionId: string, workspaceId: string) {
   return operation(async () => (await db().query<{id:string;body:string;alt_text:string|null}>(`SELECT v.id,v.body,v.alt_text
    FROM output_versions v JOIN actions a ON a.id=v.action_id AND a.workspace_id=v.workspace_id
    WHERE v.id=$1 AND a.id=$2 AND a.workspace_id=$3 AND ${ACTION_SCOPE_PREDICATE}
    AND (v.action_run_id IS NULL OR EXISTS(SELECT 1 FROM action_runs r WHERE r.id=v.action_run_id AND r.action_id=a.id AND r.workspace_id=a.workspace_id))`,[versionId,actionId,workspaceId])).rows[0] ?? null);
  },
  async assistantWorkspace(workspaceId: string) { return (await workspaceReadRepository(client).workspaces([workspaceId]))[0] ?? null; },
  assistantLocations(workspaceId: string) { return workspaceReadRepository(client).locations([workspaceId]); },
  assistantActions(workspaceId: string, opts: {locationId?: string|null;states?: ActionState[];ids?:string[]} = {}) { return workspaceReadRepository(client).actions(workspaceId,opts); },
  assistantSnapshot(workspaceId: string, snapshotId: string) { return assistantSnapshot(workspaceId,snapshotId,null); },
  assistantLatestSnapshot(workspaceId: string, locationId: string|null) { return assistantSnapshot(workspaceId,null,locationId); },
  async assistantDiff(id: string|null, workspaceId: string, headJobId: string|null) {
   return operation(async () => {
   if(!id || !headJobId) return null;
   // A snapshot pins one comparison; another base may have a newer diff for this head.
   const row=(await db().query<ScanDiffRow>(`SELECT ${DIFF_COLUMNS} FROM scan_diffs d
    WHERE id=$1 AND head_job_id=$3
    AND EXISTS(SELECT 1 FROM audit_jobs h JOIN audit_jobs b ON b.id=d.base_job_id
      AND b.workspace_id=h.workspace_id AND b.location_id IS NOT DISTINCT FROM h.location_id
      WHERE h.id=d.head_job_id AND h.workspace_id=$2
      AND (h.location_id IS NULL OR EXISTS(SELECT 1 FROM locations l WHERE l.id=h.location_id AND l.workspace_id=h.workspace_id)))`,[id,workspaceId,headJobId])).rows[0];
   return row ?? null;
   });
  },
  assistantBrand(workspaceId: string, generationActorId?: string) {
   // Generation explicitly supplies the verified actor. Explanation-only reads
   // retain their read-only behavior and never initialize a profile.
   if(generationActorId) return operation(async()=> (await db().query<{profile:{voice:string|null;approved_claims:unknown;prohibited_terms:unknown;languages:unknown;facts:unknown;current_revision_id:string}}>('SELECT public.brand_snapshot_for_generation($1,$2) AS profile',[workspaceId,generationActorId])).rows[0].profile);
   return operation(async ()=>(await db().query<{voice:string|null;approved_claims:unknown;prohibited_terms:unknown;languages:unknown;facts:unknown;current_revision_id?:string|null}>(`SELECT COALESCE(r.profile->>'voice',p.voice) AS voice,
    COALESCE(r.profile->'approved_claims',to_jsonb(p.approved_claims)) AS approved_claims,COALESCE(r.profile->'prohibited_terms',to_jsonb(p.prohibited_terms)) AS prohibited_terms,
    COALESCE(r.profile->'languages',to_jsonb(p.languages)) AS languages,COALESCE(r.profile->'facts',p.facts) AS facts,p.current_revision_id
    FROM brand_profiles p LEFT JOIN brand_revisions r ON r.workspace_id=p.workspace_id AND r.id=p.current_revision_id WHERE p.workspace_id=$1`,[workspaceId])).rows[0] ?? null);
  },
  assistantReviewData(workspaceId: string, jobId: string) {
   return operation(async ()=>(await db().query<{raw_data:unknown}>(`SELECT raw_data FROM audit_jobs j WHERE id=$1 AND workspace_id=$2
    AND (location_id IS NULL OR EXISTS(SELECT 1 FROM locations l WHERE l.id=j.location_id AND l.workspace_id=j.workspace_id))`,[jobId,workspaceId])).rows[0]?.raw_data ?? null);
  },
  // P2.3 item 11: query_text was written at scan time and never read back
  // anywhere. Un-cited only -- a query the business WAS cited for is not
  // "search could not find you", so it does not belong in an FAQ prompt.
  assistantAeoQueries(workspaceId: string, jobId: string) {
   return operation(async ()=>(await db().query<{query_text:string}>(`SELECT DISTINCT s.query_text FROM aeo_surface_snapshots s
    JOIN audit_jobs j ON j.id=s.job_id AND j.workspace_id=$2
    WHERE s.job_id=$1 AND s.cited=false`,[jobId,workspaceId])).rows.map(r=>r.query_text));
  },
  /**
   * Draft and changes-requested versions on open actions (P4.3 signal 2),
   * oldest first. Read-only. A location also admits workspace-wide actions,
   * exactly as `actions()` does, and the action scope predicate rejects rows
   * whose parent references are inconsistent. `created_at` is returned as UTC
   * ISO text so callers can compare it without a driver Date.
   */
  assistantWaitingVersions(workspaceId: string, locationId: string | null) {
   return operation(async () => {
    const result=await db().query<{id:string;action_id:string;version_no:number;approval_state:'draft'|'changes_requested';created_at:string;location_id:string|null}>(
     `SELECT v.id,v.action_id,v.version_no,v.approval_state,to_char(v.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,a.location_id
      FROM output_versions v JOIN actions a ON a.id=v.action_id AND a.workspace_id=v.workspace_id
      WHERE a.workspace_id=$1 AND v.approval_state IN ('draft','changes_requested')
       AND a.action_state NOT IN ('completed','dismissed','cancelled','expired')
       AND ${ACTION_SCOPE_PREDICATE}
       AND ($2::uuid IS NULL OR a.location_id=$2 OR a.location_id IS NULL)
      ORDER BY v.created_at ASC,v.id ASC LIMIT 20`,[workspaceId,locationId]);
    return result.rows;
   });
  },
  /** Newest `google_gbp` connection status (P4.3 signal 3), or null with no row. Same selection as action derivation. */
  assistantGoogleConnection(workspaceId: string) {
   return operation(async () => {
    const row=(await db().query<{status:'active'|'expired'|'revoked'|'error'}>("SELECT status FROM oauth_connections WHERE workspace_id=$1 AND provider='google_gbp' ORDER BY connected_at DESC,id DESC LIMIT 1",[workspaceId])).rows[0];
    return row ? {status:row.status} : null;
   });
  },
  /**
   * Recorded AI spend in the last 24 hours (P3.5a), globally and for one
   * workspace. Action runs, Studio assistant turns and report summaries share the ledger: live
   * Studio drafts are already in action_runs, while Studio chat/classifier
   * spend lives on its assistant message. A null cost marks unknown usage so
   * budgets cannot treat it as zero.
   */
  aiSpend24h(workspaceId: string | null) {
   return operation(async () => {
    const row=(await db().query<{global_usd:number;workspace_usd:number;global_unknown:boolean;workspace_unknown:boolean}>(`WITH spend AS (
      SELECT workspace_id,
        coalesce(cost_usd,(input #>> '{provider_usage,knownCostUsd}')::numeric) AS cost,
        (cost_usd IS NULL AND NOT (coalesce(input,'{}'::jsonb) ? 'provider_usage') AND state NOT IN ('queued','running'))
          OR input #>> '{provider_usage,status}' IN ('unknown','partial')
          OR (state NOT IN ('queued','running') AND input #>> '{provider_usage,status}'='pending') AS usage_unknown
      FROM action_runs WHERE created_at > now() - interval '24 hours'
      UNION ALL
      SELECT c.workspace_id, m.cost_usd AS cost, (m.cost_usd IS NULL) AS usage_unknown
      FROM studio_messages m JOIN studio_conversations c ON c.id=m.conversation_id AND c.workspace_id=m.workspace_id
      WHERE m.role='assistant' AND m.message_state='complete' AND m.created_at > now() - interval '24 hours'
      UNION ALL
      SELECT workspace_id, cost_usd AS cost,
        cost_usd IS NULL AND (finished_at IS NOT NULL OR started_at <= now() - $2::int * interval '1 second') AS usage_unknown
      FROM report_summary_runs WHERE started_at > now() - interval '24 hours'
    ) SELECT
      coalesce(sum(cost),0)::float8 AS global_usd,
      coalesce(sum(cost) FILTER (WHERE workspace_id=$1),0)::float8 AS workspace_usd,
      coalesce(bool_or(usage_unknown),false) AS global_unknown,
      coalesce(bool_or(usage_unknown) FILTER (WHERE workspace_id=$1),false) AS workspace_unknown
      FROM spend`,[workspaceId, REPORT_SUMMARY_RETRY_SECONDS])).rows[0];
    return {globalUsd:Number(row.global_usd),workspaceUsd:Number(row.workspace_usd),
     ...(row.global_unknown?{globalUsageUnknown:true}:{}),...(row.workspace_unknown?{workspaceUsageUnknown:true}:{})};
   });
  },
  /**
   * Persist a finished assistant draft as a terminal `action_runs` row and
   * return its id.
   *
   * The point is custody of the TEXT. Before this, the operator sheet handed
   * the model's body to the browser and the browser posted it back to
   * `/versions`, where `author_type` was hard-coded `'user'`: the append-only
   * log then asserted a member wrote what a model produced, no `action_runs`
   * row existed so `output_versions.action_run_id` was null, and the
   * `llmComplete` usage was never costed. A marker travelling beside the body
   * could not have fixed that -- anything the client carries, the client can
   * drop or swap. Only a body the server already holds can be attributed.
   *
   * The action row itself is untouched: the assistant is read-only in
   * authority (CLAUDE.md §3.8), so this records that a model ran, never that
   * the owner acted on it.
   */
  recordAssistantDraft(input: RecordAssistantDraftInput) {
   return operation(async () => {
    const scope=await actionScope(input.actionId);
    if(!scope || scope.workspaceId!==input.workspaceId) throw new Error('artifact_scope_mismatch');
    const row=(await db().query<{id:string}>(`INSERT INTO action_runs(workspace_id,action_id,agent_key,state,input,output,model,prompt_version,input_tokens,output_tokens,cost_usd,requested_by,started_at,finished_at)
     VALUES($1,$2,$3,'succeeded',$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz,$12::timestamptz) RETURNING id`,
     [scope.workspaceId,input.actionId,input.agentKey,JSON.stringify({source:'assistant',intent:input.intentId,surface:input.surface,locale:input.locale}),
      JSON.stringify(input.output),input.model,input.promptVersion,input.usage.inputTokens,input.usage.outputTokens,input.costUsd,input.actorId,input.finishedAt])).rows[0];
    return row.id;
   });
  },
  /**
   * A failed assistant draft as a terminal `failed` run. It can never be
   * redeemed into a version, because assistantDraft reads only
   * state='succeeded'. The action row is untouched.
   */
  recordAssistantDraftFailure(input: RecordAssistantDraftFailureInput) {
   return operation(async () => {
    const scope=await actionScope(input.actionId);
    if(!scope || scope.workspaceId!==input.workspaceId) throw new Error('artifact_scope_mismatch');
    const row=(await db().query<{id:string}>(`INSERT INTO action_runs(workspace_id,action_id,agent_key,state,input,output,model,prompt_version,error,input_tokens,output_tokens,cost_usd,requested_by,started_at,finished_at)
     VALUES($1,$2,$3,'failed',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::timestamptz,$13::timestamptz) RETURNING id`,
     [scope.workspaceId,input.actionId,input.agentKey,JSON.stringify({source:'assistant',intent:input.intentId,surface:input.surface,locale:input.locale}),
      input.reason==='facts_needed'?JSON.stringify({facts_needed:input.factsNeeded}):null,input.model,input.promptVersion,input.reason,
      input.usage.inputTokens,input.usage.outputTokens,input.costUsd,input.actorId,input.finishedAt])).rows[0];
    return row.id;
   });
  },
  /**
   * The version a saved assistant draft was already redeemed into, if any.
   * Saving the same draft again (a reloaded conversation, a retry) returns that
   * version instead of creating a duplicate.
   */
  assistantDraftVersion(runId: string, actionId: string, workspaceId: string) {
   return operation(async ()=>(await db().query<{id:string;version_no:number}>(`SELECT v.id,v.version_no FROM output_versions v JOIN action_runs r ON r.id=v.action_run_id
    WHERE v.action_run_id=$1 AND r.action_id=$2 AND r.workspace_id=$3 ORDER BY v.version_no DESC LIMIT 1`,[runId,actionId,workspaceId])).rows[0] ?? null);
  },
  /**
   * The server's own copy of an assistant draft, for redeeming into a version.
   * `input->>'source'` keeps this to assistant drafts: an ordinary agent run
   * already produced its version through `finish()` and must not be redeemable
   * a second time by id.
   */
  assistantDraft(runId: string, actionId: string, workspaceId: string) {
   return operation(async ()=>(await db().query<AssistantDraftRow>(`SELECT output,agent_key,prompt_version,input FROM action_runs
    WHERE id=$1 AND action_id=$2 AND workspace_id=$3 AND state='succeeded' AND input->>'source'='assistant'`,[runId,actionId,workspaceId])).rows[0] ?? null);
  },
  /**
   * The one gateway every version passes through: an owner edit and an
   * assistant redemption (lib/workspace/versions.ts) and an agent run's
   * finish() below. It applies the offer binding (spec §1.3,
   * lib/workspace/offer-binding.ts) from the action's offer_id column and the
   * base version's meta, read on the same client, so no caller can name an
   * offer revision through meta.
   */
  createOutputVersion(input: CreateOutputVersionInput) {
   return operation(async () => {
    const scope=await actionScope(input.actionId);
    if (!scope) throw new Error('artifact_scope_mismatch');
    let baseMeta: Record<string, unknown> | null = null;
    let baseScope: VersionScope | null = null;
    if (input.baseVersionId) {
     const base=(await db().query<{action_id:string;meta:unknown}>('SELECT action_id,meta FROM output_versions WHERE id=$1',[input.baseVersionId])).rows[0];
     // Missing/foreign-action/stale bases keep the atomic function's conflict result.
     if (base?.action_id === input.actionId) {
      baseScope = await versionScope(input.baseVersionId);
      if (!baseScope) throw new Error('artifact_scope_mismatch');
      baseMeta = asRecord(base.meta);
     }
    }
    let campaignRunId: string | undefined;
    if(input.actionRunId) {
     const run = (await db().query<{ campaign_run_id: string | null }>(
      `SELECT CASE WHEN agent_key='promotion_copy' AND input ? 'campaign' THEN id END AS campaign_run_id
       FROM action_runs WHERE id=$1 AND action_id=$2 AND workspace_id=$3`,
      [input.actionRunId, input.actionId, scope.workspaceId],
     )).rows[0];
     if (!run) throw new Error('artifact_scope_mismatch');
     if (input.authorType === 'agent') campaignRunId = run.campaign_run_id ?? undefined;
    }
    const actionOfferId=(await db().query<{offer_id:string|null}>('SELECT offer_id FROM actions WHERE id=$1',[input.actionId])).rows[0]?.offer_id ?? null;
    const meta = bindOfferMeta(asRecord(input.meta), {
     actionOfferId, offerRevision: input.offerRevision, baseMeta, campaignRunId, memberEdit: input.authorType === 'user',
    });
    const save = (repo: WorkflowRepository) => repo.createOutputVersion({...input,meta:meta as Json});
    // A new campaign run already locked its own origin in checkCampaignFinish.
    if (baseScope?.campaign && !campaignRunId) return writeVersion(baseScope, input.actor, save);
    return save(workflowRepository(db()));
   });
  },
  approveOutputVersion(versionId: string, actor: string, comment: string | null) {
   return operation(async () => writeVersion(await versionScope(versionId), actor, repo => repo.approveOutputVersion(versionId,actor,comment)));
  },
  decideOutputVersion(versionId: string, actor: string, decision: string, comment: string | null) {
   return operation(async () => writeVersion(await versionScope(versionId), actor, repo => repo.decideOutputVersion(versionId,actor,decision,comment)));
  },
  exportOutputVersion(versionId: string, actor: string, mode: string, clientKey: string) {
   return operation(async () => {
    const scope = await versionScope(versionId);
    if (!scope) throw new Error('version_not_found');
    return writeVersion(scope, actor, async (repo, tx) => {
     const locked = await tx.query(
      `SELECT id FROM output_versions WHERE workspace_id=$1 AND action_id=$2 AND id=$3 FOR UPDATE`,
      [scope.workspaceId, scope.actionId, scope.versionId],
     );
     if (!locked.rows.length) throw new Error('version_not_found');
     const key = exportIntentKey(scope.versionId, mode, clientKey);
     const receipt = await repo.exportOutputVersion(versionId, actor, mode, key);
     if (receipt.version_id !== scope.versionId || receipt.state !== 'exported') throw new Error('version_not_found');
     // The RPC reconciles an uncertain write before checking eligibility. A
     // historical receipt alone cannot authorize another copy or download.
     if (receipt.kind === 'existing') {
      const current = await tx.query<{ approval_state: string; counted: boolean }>(
       `SELECT v.approval_state, public.offer_current_for_version(v), d.counted
        FROM output_versions v JOIN deliveries d ON d.workspace_id=v.workspace_id AND d.version_id=v.id
        WHERE v.id=$1 AND d.id=$2 AND d.created_by=$3 AND d.mode=$4 AND d.state='exported'`,
       [scope.versionId, receipt.delivery_id, actor, mode],
      );
      if (!current.rows.length) throw new Error('version_not_found');
      if (current.rows[0].approval_state !== 'approved') throw new Error('not_approved');
      return { ...receipt, receipt_counted: current.rows[0].counted };
     }
     return { ...receipt, receipt_counted: receipt.counted };
    }, true);
   });
  },
 };
}
export type ArtifactRepository = ReturnType<typeof artifactRepository>;

/** Live drafting has a read-only repository capability; saving is an explicit separate action. */
export type LiveAssistantRepository = Pick<ArtifactRepository,'actionScope'|'assistantWorkspace'|'assistantLocations'|'assistantActions'|'assistantSnapshot'|'assistantLatestSnapshot'|'assistantDiff'|'assistantBrand'|'assistantReviewData'|'assistantVersion'|'versionScope'|'aiSpend24h'|'assistantWaitingVersions'|'assistantGoogleConnection'>;


export interface QueueActionRunInput {
 actionId: string;
 actorId: string;
 agentKey: string;
 input: Record<string, unknown>;
 promptVersion: string;
 model: string | null;
 now: Date;
 providedInputs?: Record<string, unknown>;
}
export interface RunAttribution { runId: string; actorId: string; locale: string; ipHash?: string | null }
export interface FinishActionRunInput extends RunAttribution {
 usage: LLMUsage;
 costUsd: number | null;
 output: AgentOutput | null;
 factsNeeded?: string[];
 error?: string;
 reason?: string;
 lengthCorrection?: { limit: number; original: number; final: number | null; corrected: boolean };
 offerIssue?: "offer_price_mismatch" | "offer_dates_missing" | "offer_prohibited_term";
 finishedAt: Date;
 /** The offer revision the run read (P4.1); bound onto the version by createOutputVersion. */
 offerRevision?: number;
}
export type ActionRunCompletion = {runId:string;state:'succeeded';versionId?:string;versionNo?:number;factsNeeded?:string[]}
 | {runId:string;state:'failed';error:string;usagePending?:boolean};
type RunTransaction = <T>(run: (client: PoolClient) => Promise<T>) => Promise<T>;

/**
 * F-14: queue() refuses a second run while this action already has a live one.
 * A double-click or a retry after a lost response used to start another paid
 * model call and write a second draft. The window is the reaper's staleness
 * threshold, so a run stranded past it never blocks a fresh explicit run.
 */
export class ActionRunInFlightError extends Error {
 constructor() { super('action_run_in_flight'); this.name='ActionRunInFlightError'; }
}
export class ActionRunUsageUncertainError extends Error {
 constructor() { super('provider_usage_pending'); this.name='ActionRunUsageUncertainError'; }
}
export interface ProviderUsageAttribution {
 runId:string; actorId:string; workspaceId:string; attemptId:string; locale?:string;
}
export interface FinishAssistantDraftInput {
 runId:string;
 result:{ok:true;draft:RecordAssistantDraftInput}|{ok:false;failure:RecordAssistantDraftFailureInput};
}
type PersistedRun = { id:string;action_id:string;workspace_id:string;location_id:string|null;agent_key:string;prompt_version:string;requested_by:string|null;state:string;input:Record<string,unknown> };

/**
 * All run writes require an explicit transaction capability. Its callback owns
 * the connection; injected callers keep their pool or existing transaction.
 * Calls are short and never enclose model/provider work. Savepoints keep each
 * operation atomic even when a caller catches an error in a larger transaction.
 * Membership and evidence-location authorization must precede queue().
 */
export function actionRunRepository(transaction: RunTransaction = withTransaction) {
 async function atomic<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  try {
   return await transaction(async client => {
    const savepoint=`artifact_run_${randomUUID().replaceAll('-','')}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
     const result=await run(client);
     await client.query(`RELEASE SAVEPOINT ${savepoint}`);
     return result;
    } catch(error) {
     await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
     await client.query(`RELEASE SAVEPOINT ${savepoint}`);
     throw error;
    }
   });
  } catch(error) {
   if(error instanceof ActionRunInFlightError || error instanceof ActionRunUsageUncertainError ||
      error instanceof CampaignReplay || error instanceof CampaignError) throw error;
   throw new Error('artifact_run_operation_failed');
  }
 }
 /**
  * The state precondition here is the fence for lib/repositories/action-run-reaper.ts,
  * which has no lease token by design. A worker whose handler was killed and whose
  * run was later reaped to 'timed_out' cannot come back and overwrite it: the
  * `row.state !== state` check makes finish() throw `invalid_run_transition`
  * (surfaced as `artifact_run_operation_failed`), so no output_version is created,
  * `actions.action_state` is not moved and no audit row is written. Relaxing this
  * precondition — for example an "upsert the terminal state" refactor — would
  * silently re-open that overwrite hole.
  */
 async function loadRun(client: PoolClient, input: RunAttribution, state: string): Promise<PersistedRun> {
  const row=(await client.query<PersistedRun>(`SELECT r.id,r.action_id,r.workspace_id,a.location_id,r.agent_key,r.prompt_version,r.requested_by,r.state,r.input
   FROM action_runs r JOIN actions a ON a.id=r.action_id AND a.workspace_id=r.workspace_id
   WHERE r.id=$1 FOR UPDATE OF r,a`,[input.runId])).rows[0];
  if(!row || row.state!==state || row.requested_by!==input.actorId || !await artifactRepository(client).actionScope(row.action_id)) throw new Error('invalid_run_transition');
  return row;
 }
 async function audit(client:PoolClient,row:PersistedRun,input:RunAttribution,event:string,payload:Record<string,unknown>) {
  await client.query(`INSERT INTO audit_events(workspace_id,location_id,actor_type,actor_id,event,entity_type,entity_id,payload)
   VALUES($1,$2,'user',$3,$4,'action_run',$5,$6)`,[row.workspace_id,row.location_id,input.actorId,event,row.id,
   JSON.stringify({locale:input.locale,...(input.ipHash?{ip_hash:input.ipHash}:{}),agent_key:row.agent_key,action_id:row.action_id,...payload})]);
 }
 async function writeUsage(client:PoolClient, row:PersistedRun, usage:ProviderUsageRecord) {
  await client.query(`UPDATE action_runs SET input=jsonb_set(coalesce(input,'{}'::jsonb),'{provider_usage}',$2::jsonb,true),
   input_tokens=$3,output_tokens=$4,cost_usd=$5 WHERE id=$1`,
   [row.id,JSON.stringify(usage),usage.inputTokens,usage.outputTokens,usage.costUsd]);
 }
 async function restoreRecordedUsage(client:PoolClient,row:PersistedRun) {
  const usage=providerUsageFromInput(asRecord(row.input));
  if(usage) await client.query('UPDATE action_runs SET input_tokens=$2,output_tokens=$3,cost_usd=$4 WHERE id=$1',
   [row.id,usage.inputTokens,usage.outputTokens,usage.costUsd]);
 }
 async function usageRun(client:PoolClient,input:ProviderUsageAttribution):Promise<PersistedRun> {
  const row=(await client.query<PersistedRun>(`SELECT r.id,r.action_id,r.workspace_id,a.location_id,r.agent_key,r.prompt_version,r.requested_by,r.state,r.input
   FROM action_runs r JOIN actions a ON a.id=r.action_id AND a.workspace_id=r.workspace_id
   WHERE r.id=$1 AND r.workspace_id=$2 AND r.requested_by=$3 FOR UPDATE OF r`,
   [input.runId,input.workspaceId,input.actorId])).rows[0];
  // Accounting belongs to the already-authorized request, even if membership
  // was subsequently revoked. This capability cannot write output or versions.
  if(!row || !/^[0-9a-f-]{36}$/i.test(input.attemptId)) throw new Error('invalid_provider_attribution');
  return row;
 }
 return {
  prepareCampaign(input: RunTarget) {
   return atomic(client => prepareCampaign(client, input));
  },
  queue(input:QueueActionRunInput):Promise<string> {
   return atomic(async client => {
    const campaign = input.input.campaign === undefined ? null : {
     actionId: input.actionId, actorId: input.actorId, command: parseCampaignCommand(input.input.campaign),
    };
    if (campaign) {
     if (input.agentKey !== 'promotion_copy' || input.providedInputs ||
         input.input.offer_revision !== campaign.command.expectedOfferRevision || input.input.offer_id !== campaign.command.offerId)
      throw new CampaignError('invalid_campaign');
     await admitCampaign(client, campaign);
     input = { ...input, input: { ...input.input, campaign: campaign.command } };
    } else {
     await client.query('SELECT id FROM actions WHERE id=$1 FOR UPDATE',[input.actionId]);
    }
    const scope=await artifactRepository(client).actionScope(input.actionId);
    if(!scope) throw new Error('artifact_scope_mismatch');
    // Read under the action row lock above, so two concurrent requests
    // serialize here and the second one sees the first one's committed run.
    const live=(await client.query(`SELECT id FROM action_runs WHERE action_id=$1 AND state IN ('queued','running')
     AND COALESCE(started_at,created_at) > now() - ($2::double precision * interval '1 millisecond') LIMIT 1`,[input.actionId,RUN_STALE_AFTER_MS])).rows[0];
    if(live) throw new ActionRunInFlightError();
    const uncertain=(await client.query(`SELECT id FROM action_runs WHERE action_id=$1
     AND input #>> '{provider_usage,status}' IN ('pending','unknown','partial') LIMIT 1`,[input.actionId])).rows[0];
    if(uncertain) throw new ActionRunUsageUncertainError();
    if(input.providedInputs) await client.query('UPDATE actions SET provided_inputs=$2,updated_at=$3 WHERE id=$1',[input.actionId,JSON.stringify(input.providedInputs),input.now]);
    const base=campaign ? campaign.command.baseVersionId : (await client.query<{id:string}>('SELECT id FROM output_versions WHERE action_id=$1 ORDER BY version_no DESC,id DESC LIMIT 1',[input.actionId])).rows[0]?.id??null;
    const row=(await client.query<{id:string}>(`INSERT INTO action_runs(workspace_id,action_id,agent_key,state,input,prompt_version,model,requested_by,created_at)
     VALUES($1,$2,$3,'queued',$4,$5,$6,$7,$8) RETURNING id`,[scope.workspaceId,input.actionId,input.agentKey,JSON.stringify({...input.input,base_version_id:base}),input.promptVersion,input.model,input.actorId,input.now])).rows[0];
    if(!row) throw new Error('run_insert_failed');
    if (campaign) await appendCampaignMarker(client, campaign, scope.workspaceId, row.id, input.input.locale);
    return row.id;
   });
  },
  start(input:RunAttribution):Promise<void> {
   return atomic(async client => {
    const row=await loadRun(client,input,'queued');
    await client.query("UPDATE action_runs SET state='running',started_at=now() WHERE id=$1",[row.id]);
    await audit(client,row,input,'run.started',{});
   });
  },
  beginProviderAttempt(input:ProviderUsageAttribution & Pick<ProviderAttempt,'model'|'provider'|'sessionId'> & {startedAt:Date}):Promise<void> {
   return atomic(async client=>{
    const {provider,sessionId}=input;
    if(sessionId!==undefined && sessionId!==input.runId) throw new Error('invalid_provider_attempt');
    const row=await usageRun(client,input);
    if(row.state!=='running') throw new Error('invalid_provider_transition');
    const previous=providerUsageFromInput(asRecord(row.input));
    const usage=beginProviderUsage(previous,{id:input.attemptId,model:input.model,startedAt:input.startedAt.toISOString(),provider,sessionId});
    if(usage===previous) return;
    await writeUsage(client,row,usage);
    await audit(client,row,{...input,locale:input.locale ?? 'en'},'run.provider_reserved',{attempt_id:input.attemptId});
   });
  },
  observeProviderAttempt(input:ProviderUsageAttribution & {observation:ProviderUsageObservation;finishedAt:Date}):Promise<void> {
   return atomic(async client=>{
    const row=await usageRun(client,input);
    const previous=providerUsageFromInput(asRecord(row.input));
    if(!previous) throw new Error('provider_reservation_missing');
    const usage=settleProviderUsage(previous,input.attemptId,input.observation,input.finishedAt.toISOString());
    if(usage===previous) return;
    await writeUsage(client,row,usage);
    await audit(client,row,{...input,locale:input.locale ?? 'en'},'run.usage_observed',
     {attempt_id:input.attemptId,state:input.observation.state,late:input.observation.late ?? false});
   });
  },
  finishAssistantDraft(input:FinishAssistantDraftInput):Promise<{draftRunId:string;state:'succeeded'|'failed'}> {
   return atomic(async client => {
    const data=input.result.ok?input.result.draft:input.result.failure;
    const attribution={runId:input.runId,actorId:data.actorId,locale:data.locale};
    const row=await loadRun(client,attribution,'running');
    const stored=asRecord(row.input);
    if(row.action_id!==data.actionId || row.workspace_id!==data.workspaceId || row.agent_key!==data.agentKey
      || row.prompt_version!==data.promptVersion || stored.source!=='assistant' || stored.intent!==data.intentId
      || stored.surface!==data.surface || stored.locale!==data.locale) throw new Error('invalid_run_transition');
    const membership=(await client.query<{role:string;location_scope:string[]|null}>("SELECT role,location_scope FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND accepted_at IS NOT NULL",[row.workspace_id,data.actorId])).rows[0];
    const evidenceLocation=asRecord(stored.context).locationId;
    if(!membership || !['owner','manager'].includes(membership.role)
      || (membership.location_scope && [row.location_id,evidenceLocation].some(id=>typeof id==='string' && !membership.location_scope!.includes(id)))) throw new Error('invalid_run_transition');
    const state=input.result.ok?'succeeded':'failed';
    const output=input.result.ok?input.result.draft.output:input.result.failure.reason==='facts_needed'?{facts_needed:input.result.failure.factsNeeded}:null;
    await client.query('UPDATE action_runs SET state=$2,output=$3,error=$4,input_tokens=$5,output_tokens=$6,cost_usd=$7,finished_at=$8 WHERE id=$1',
      [row.id,state,JSON.stringify(output),input.result.ok?null:input.result.failure.reason,data.usage.inputTokens,data.usage.outputTokens,data.costUsd,data.finishedAt]);
    await restoreRecordedUsage(client,row);
    await audit(client,row,attribution,input.result.ok?'run.succeeded':'run.failed',{source:'assistant',intent:data.intentId,...(input.result.ok?{}:{reason:input.result.failure.reason})});
    // Preview custody only: never create a version or change action approval/state.
    return {draftRunId:row.id,state};
   });
  },
  finish(input:FinishActionRunInput):Promise<ActionRunCompletion> {
   return atomic(async client => {
    const campaign = input.offerRevision === undefined ? null : await checkCampaignFinish(client, input.runId, input.actorId);
    const row=await loadRun(client,input,'running');
    if (row.input?.campaign && (!campaign || input.offerRevision !== campaign.command.expectedOfferRevision || campaign.refusal)) {
     const reason = campaign?.refusal ?? "offer_changed";
     input = { ...input, output: null, factsNeeded: [], reason, error: reason };
    }
    const factsNeeded=input.output?.facts_needed.length ? input.output.facts_needed : input.factsNeeded ?? [];
    if(!input.error && !input.output && !factsNeeded.length) throw new Error('missing_run_output');
    let version: {version_id:string;version_no:number} | undefined;
    if(!input.error && !factsNeeded.length && input.output) {
     const output=input.output;
     const storedBase=asRecord(row.input).base_version_id;
     const baseVersionId=campaign ? campaign.command.baseVersionId : typeof storedBase==='string' ? storedBase : null;
     // A server-side conflict aborts the statement's transaction. Undo only
     // version creation, keeping the terminal run and measured usage writable.
     await client.query('SAVEPOINT run_version');
     try {
      version = await artifactRepository(client).createOutputVersion({actionId:row.action_id,actor:input.actorId,authorType:'agent',actionRunId:row.id,
       body:output.body,alt:output.alt_text ?? null,meta:{title:output.title,acceptance_criteria:output.acceptance_criteria,warnings:output.warnings,facts_used:output.facts_used,agent_key:row.agent_key,prompt_version:row.prompt_version} as Json,
       baseVersionId,offerRevision:input.offerRevision ?? null});
     } catch (error) {
      if (!(error instanceof Error) || error.message !== 'version_conflict') throw error;
      await client.query('ROLLBACK TO SAVEPOINT run_version');
      input = { ...input, output: campaign ? null : output, reason: 'version_conflict', error: 'version_conflict' };
     }
     await client.query('RELEASE SAVEPOINT run_version');
    }
    const state=input.error?'failed':'succeeded';
    // Only the server's category survives rejection. Never store the failed copy.
    const storedOutput = input.error === 'offer_conflict' && input.offerIssue
      ? { offer_issue: input.offerIssue }
      : input.output ?? (factsNeeded.length ? { facts_needed: factsNeeded } : null);
    await client.query('UPDATE action_runs SET state=$2,output=$3,error=$4,input_tokens=$5,output_tokens=$6,cost_usd=$7,finished_at=$8 WHERE id=$1',
     [row.id,state,JSON.stringify(storedOutput),input.error ?? null,input.usage.inputTokens,input.usage.outputTokens,input.costUsd,input.finishedAt]);
    await restoreRecordedUsage(client,row);
    if(!input.error) await client.query('UPDATE actions SET action_state=$2,updated_at=$3 WHERE id=$1',[row.action_id,factsNeeded.length?'needs_input':'in_progress',input.finishedAt]);
    // Provider warnings and missing-fact questions can quote the private brief.
    const payload = input.error ? { reason: input.reason ?? 'unknown' }
     : version ? { version_id: version.version_id, version_no: version.version_no,
        ...(campaign ? {} : { warnings: input.output?.warnings ?? [] }) }
     : campaign ? { facts_needed_count: factsNeeded.length } : { facts_needed: factsNeeded };
    const correction = input.lengthCorrection;
    await audit(client,row,input,input.error?'run.failed':'run.succeeded',{
     ...payload,
     ...(correction && { length_correction: {
      limit: correction.limit, original: correction.original, final: correction.final, corrected: correction.corrected,
     } }),
    });
    const usageStatus=providerUsageFromInput(asRecord(row.input))?.status;
    if(input.error) return {runId:row.id,state:'failed',error:input.error,
     ...(['pending','unknown','partial'].includes(usageStatus ?? '')?{usagePending:true}:{})};
    return version?{runId:row.id,state:'succeeded',versionId:version.version_id,versionNo:version.version_no}:{runId:row.id,state:'succeeded',factsNeeded};
   });
  },
 };
}
export type ActionRunRepository=ReturnType<typeof actionRunRepository>;
