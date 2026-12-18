import "server-only";
import type { PoolClient } from "pg";
import { getPool } from "../db/client";
import type { ActiveScope } from "../studio/active-scope";
import type { CampaignPosting, CampaignPostingTarget, CampaignState, CampaignVersion } from "../studio/campaign-state";
import { COPY_FOLLOW_UP_EVENT } from "../workspace/copy-follow-up";
import { parseCampaignCommand } from "../studio/campaign-command";
import { STUDIO_MESSAGE_PAGE } from "../studio/types";
import { RUN_STALE_AFTER_MS } from "../workspace/run-stale";

type Scope = Pick<ActiveScope, "workspaceId" | "locationId" | "conversationId">;
type StoredVersion = Omit<CampaignVersion, "warnings"> & { warnings: unknown };
type Row = {
  request_id: string;
  run_id: string;
  action_id: string;
  offer_id: string;
  channel: "instagram" | "google";
  state: string;
  current_offer: boolean;
  version_conflict: boolean;
  usage_pending: boolean;
  action_usage_pending: boolean;
  completed: boolean;
  stranded: boolean;
  needs_input: boolean;
  input_hint: Extract<CampaignState, { usagePending: boolean }>["inputHint"] | null;
  facts_needed: unknown;
  live_reports: CampaignPosting[] | null;
  editable_command: unknown;
  original: StoredVersion | null;
  latest_edit: StoredVersion | null;
  latest_id: string | null;
  posting: CampaignPosting | null;
  manual_posting: CampaignPostingTarget | null;
};

function versionOf(version: StoredVersion): CampaignVersion {
  const { warnings } = version;
  return { ...version, warnings: Array.isArray(warnings) ? warnings.filter((w): w is string => typeof w === "string") : [] };
}

// Provider questions can quote private wording. Only return known field
// identifiers, never turn a question into an offer or authorization decision.
function missingField(facts: unknown) {
  if (!Array.isArray(facts)) return;
  for (const fact of facts) {
    if (typeof fact !== "string") continue;
    switch (fact.trim().toLowerCase().replaceAll("_", " ")) {
      case "booking method": case "booking instruction": case "bookinginstruction":
      case "訂座方式": case "訂位方式": case "預約方式": return "booking_method";
      case "audience": case "target audience": case "目標客群": return "target_audience";
      case "goal": case "promotion goal": case "推廣目標": return "promotion_goal";
    }
  }
}

function toState(row: Row): CampaignState {
  const work = { requestId: row.request_id, actionId: row.action_id, runId: row.run_id, channel: row.channel };
  const usagePending = !!row.usage_pending || !!row.action_usage_pending;
  const changed = () => ({ ...work, status: "changed" as const, usagePending, canStartBrief: !!row.editable_command });
  if (!row.current_offer || row.version_conflict) return changed();
  const command = row.editable_command ? parseCampaignCommand(row.editable_command) : undefined;
  const canGenerate = !!command && !row.completed && !usagePending;
  const ref = command ? { ...work, command, canGenerate } : work;
  if (row.state === "queued" || row.state === "running") {
    return { ...ref, canGenerate: false, status: row.stranded ? "failed" : "pending", usagePending: usagePending || row.stranded };
  }
  if (row.state === "succeeded" && row.original) {
    const earlier = row.live_reports?.filter(report => report.versionId !== row.posting?.versionId);
    return {
      ...ref, status: "ready", version: versionOf(row.original),
      ...(usagePending && { usagePending }),
      ...(row.latest_edit && { latestEdit: versionOf(row.latest_edit) }),
      ...(row.posting && { posting: row.posting }),
      ...(earlier?.length && { earlierReports: earlier }),
      ...(command && row.manual_posting && { manualPosting: row.manual_posting }),
      newerWork: row.latest_id !== (row.latest_edit ?? row.original).versionId,
    };
  }
  if (row.state === "succeeded" && !row.needs_input) return { requestId: row.request_id, status: "unavailable" };
  // A failed attempt can outlive its base. Never invite the owner to re-run
  // yesterday's command against a teammate's new version.
  if (command && command.baseVersionId !== row.latest_id) {
    // Keep the original failure understandable after the owner has fixed it.
    // Never offer to resubmit a stale command.
    if (row.input_hint === "no_model_output" || row.input_hint === "campaign_too_long") {
      return { ...changed(), inputHint: row.input_hint, canStartBrief: false };
    }
    if (row.input_hint?.startsWith("offer_") && row.input_hint !== "offer_change_required") {
      return { ...changed(), inputHint: "offer_conflict", canStartBrief: false };
    }
    return changed();
  }
  const hint = row.input_hint ?? (row.needs_input && missingField(row.facts_needed));
  const retryable = canGenerate && !row.needs_input && (!row.input_hint || row.input_hint === "no_model_output" || row.input_hint === "campaign_too_long") &&
    ["failed", "timed_out", "cancelled"].includes(row.state);
  return { ...ref, status: row.needs_input ? "needs_input" : "failed", usagePending,
    ...(retryable && { retryable }), ...(command && hint && { inputHint: hint }) };
}

// Only fixed aliases are accepted. Project individual fields from the stored output.
const projection = (v: "v" | "e") => `jsonb_build_object('versionId',${v}.id,'versionNo',${v}.version_no,
  'approval',${v}.approval_state,'body',${v}.body,'warnings',${v}.meta->'warnings')`;

/** One query per visible page. The persisted marker, current permissions and the run
 * must still agree. A request ID alone never grants access to an action or draft. */
export async function readCampaignStates(
  scope: Scope, actorId: string, requestIds: string[], db: Pick<PoolClient, "query"> = getPool(),
): Promise<CampaignState[]> {
  if (!scope.conversationId || !requestIds.length) return [];
  if (requestIds.length > STUDIO_MESSAGE_PAGE) throw new Error("campaign_page_too_large");
  const { rows } = await db.query<Row>(
    `SELECT r.input #>> '{campaign,requestId}' AS request_id, r.id AS run_id, r.action_id, a.offer_id, r.state,
            r.input #>> '{campaign,channel}' AS channel,
            r.state='failed' AND r.error IN ('version_conflict','offer_changed','forbidden','conversation_unavailable') AS version_conflict,
            CASE WHEN c.status='active' AND wm.role IN ('owner','manager')
                 AND (c.created_by=$3 OR sm.role='editor') THEN r.input->'campaign' END AS editable_command,
            (r.input #>> '{provider_usage,status}' IN ('pending','unknown','partial') OR r.error='ai_accounting_pending') AS usage_pending,
            a.action_state='completed' AS completed,
            EXISTS (SELECT 1 FROM action_runs unsettled
              WHERE unsettled.workspace_id=a.workspace_id AND unsettled.action_id=a.id
                AND unsettled.input #>> '{provider_usage,status}' IN ('pending','unknown','partial')) AS action_usage_pending,
            COALESCE(r.started_at,r.created_at) <= now()-($6::double precision * interval '1 millisecond') AS stranded,
            jsonb_typeof(r.output->'facts_needed')='array' AND r.output->'facts_needed' <> '[]'::jsonb AS needs_input,
            r.output->'facts_needed' AS facts_needed,
            CASE WHEN r.error='offer_conflict' AND r.output->>'offer_issue' IN
                      ('offer_price_mismatch','offer_dates_missing','offer_prohibited_term') THEN r.output->>'offer_issue'
                 WHEN r.error='offer_conflict' THEN 'offer_conflict'
                 WHEN r.error='ai_accounting_pending' THEN NULL
                 -- Even old runs have a structured reason in their scoped audit event.
                 -- Do not expose the stored error string or the provider response.
                 WHEN r.state='failed' THEN (
                   SELECT failure.payload->>'reason' FROM audit_events failure
                   WHERE failure.workspace_id=r.workspace_id AND failure.entity_type='action_run'
                     AND failure.entity_id=r.id AND failure.event='run.failed'
                     AND failure.payload->>'reason' IN ('no_model_output','campaign_too_long')
                   ORDER BY failure.id DESC LIMIT 1
                 )
                 WHEN r.output ? 'body' THEN NULL
                 WHEN (r.output->'facts_needed') ? 'offer_change_required' THEN 'offer_change_required'
                 WHEN (r.output->'facts_needed') ? 'brand_voice' THEN 'brand_voice' END AS input_hint,
            o.status='confirmed' AND o.confirmed_at IS NOT NULL AND NOT public.offer_is_expired(o.valid_until,o.workspace_id)
              AND r.input #> '{campaign,expectedOfferRevision}'=to_jsonb(o.revision)
              AND a.action_state NOT IN ('cancelled','dismissed','expired') AS current_offer,
            CASE WHEN v.id IS NOT NULL THEN ${projection("v")} END AS original,
            e.id AS latest_id,
            history.posting, history.live_reports, history.manual_posting,
            CASE WHEN e.author_type='user' AND e.meta->>'campaign_run_id'=r.id::text
                    AND e.meta->>'offer_id'=o.id::text AND e.meta->'offer_revision'=to_jsonb(o.revision)
                 THEN ${projection("e")} END AS latest_edit
       FROM studio_conversations c
       JOIN workspace_members wm ON wm.workspace_id=c.workspace_id AND wm.user_id=$3 AND wm.accepted_at IS NOT NULL
       LEFT JOIN studio_conversation_members sm ON sm.workspace_id=c.workspace_id AND sm.conversation_id=c.id AND sm.user_id=$3
       JOIN action_runs r ON r.workspace_id=c.workspace_id AND r.input #>> '{campaign,conversationId}'=c.id::text
       JOIN actions a ON a.id=r.action_id AND a.workspace_id=c.workspace_id AND a.location_id IS NOT DISTINCT FROM c.location_id
       JOIN offers o ON o.id=a.offer_id AND o.workspace_id=c.workspace_id AND o.location_id IS NOT DISTINCT FROM c.location_id
       LEFT JOIN output_versions v ON v.workspace_id=a.workspace_id AND v.action_id=a.id AND v.action_run_id=r.id
              AND v.author_type='agent' AND v.meta->>'offer_id'=o.id::text
              AND v.meta->'offer_revision'=r.input #> '{campaign,expectedOfferRevision}'
       LEFT JOIN LATERAL (SELECT id,version_no,approval_state,author_type,body,meta FROM output_versions
         WHERE workspace_id=a.workspace_id AND action_id=a.id ORDER BY version_no DESC LIMIT 1) e ON true
       -- A receipt alone can enable manual reporting but cannot displace an earlier report.
       LEFT JOIN LATERAL (
         SELECT (array_agg(entry.fields ORDER BY sent.version_no DESC)
           FILTER (WHERE report.id IS NOT NULL OR reminder.id IS NOT NULL))[1] AS posting,
         jsonb_agg(entry.fields ORDER BY sent.version_no DESC)
           FILTER (WHERE report.id IS NOT NULL AND report.retracted_at IS NULL) AS live_reports,
         (array_agg(target.fields ORDER BY sent.version_no DESC)
           FILTER (WHERE report.id IS NULL AND reminder.id IS NULL))[1] AS manual_posting
         FROM output_versions sent
         CROSS JOIN LATERAL (SELECT jsonb_build_object('versionId',sent.id,'versionNo',sent.version_no,
           'locationName',(SELECT name FROM locations WHERE workspace_id=a.workspace_id AND id=a.location_id)) AS fields) target
         LEFT JOIN LATERAL (
           SELECT p.id,p.retracted_at,p.asserted_by=$3 AS by_me FROM action_applications p
           WHERE p.workspace_id=sent.workspace_id AND p.action_id=sent.action_id
             AND p.output_version_id=sent.id AND p.source='owner_asserted'
           ORDER BY (p.retracted_at IS NULL) DESC,p.asserted_at DESC,p.id DESC LIMIT 1
         ) report ON true
         LEFT JOIN LATERAL (
           SELECT id,created_at,payload->>'decision' AS decision,coalesce(payload->>'mode','copy') AS mode
           FROM audit_events WHERE workspace_id=a.workspace_id AND entity_type='action' AND entity_id=a.id
             AND event=$7 AND location_id IS NOT DISTINCT FROM a.location_id AND payload->>'versionId'=sent.id::text
           ORDER BY created_at DESC,id DESC LIMIT 1
         ) reminder ON true
         LEFT JOIN LATERAL (
           SELECT d.mode FROM deliveries d WHERE d.workspace_id=sent.workspace_id AND d.version_id=sent.id
             AND d.state='exported' AND d.mode IN ('copy','export') AND (reminder.id IS NULL OR d.mode=reminder.mode)
           ORDER BY d.created_at DESC,d.id DESC LIMIT 1
         ) delivery ON true
         CROSS JOIN LATERAL (SELECT target.fields || jsonb_build_object(
           'id',coalesce(reminder.id::text,report.id::text),
           'canReport',sent.approval_state='approved',
           'reportedByMe',coalesce(report.by_me AND report.retracted_at IS NULL,false),
           'mode',coalesce(reminder.mode,delivery.mode,'copy'),
           'status',CASE WHEN report.id IS NOT NULL THEN CASE WHEN report.retracted_at IS NULL THEN 'posted' ELSE 'unknown' END
                         WHEN reminder.decision='later' AND reminder.created_at<=now()-interval '24 hours' THEN 'pending'
                         ELSE reminder.decision END
         ) AS fields) entry
         WHERE sent.workspace_id=a.workspace_id AND sent.action_id=a.id AND sent.meta->>'campaign_run_id'=r.id::text
           AND (sent.id=v.id OR sent.author_type='user') AND (sent.approval_state='approved' OR sent.approved_at IS NOT NULL)
           AND sent.meta->>'offer_id'=o.id::text AND sent.meta->'offer_revision'=to_jsonb(o.revision)
           AND (report.id IS NOT NULL OR (sent.approval_state='approved' AND delivery.mode IS NOT NULL))
       ) history ON true
      WHERE c.id=$1 AND c.workspace_id=$2 AND c.location_id IS NOT DISTINCT FROM $4::uuid
        AND (c.created_by=$3 OR sm.role IN ('editor','viewer'))
        AND (wm.role IN ('owner','viewer') OR (wm.role='manager' AND (wm.location_scope IS NULL OR c.location_id=ANY(wm.location_scope))))
        AND r.agent_key='promotion_copy' AND r.input #>> '{campaign,requestId}'=ANY($5::text[])
        AND r.input #>> '{campaign,offerId}'=o.id::text
        AND ((a.template_key='offer-instagram-post' AND r.input #>> '{campaign,channel}'='instagram')
          OR (a.template_key='offer-google-post' AND r.input #>> '{campaign,channel}'='google'))
        AND EXISTS (SELECT 1 FROM studio_messages m WHERE m.workspace_id=c.workspace_id AND m.conversation_id=c.id
          AND m.role='user' AND m.author_id=r.requested_by AND m.parts @> jsonb_build_array(jsonb_build_object(
          'kind','campaign','requestId',r.input #>> '{campaign,requestId}','runId',r.id,'actionId',a.id)))`,
    [scope.conversationId, scope.workspaceId, actorId, scope.locationId, requestIds, RUN_STALE_AFTER_MS, COPY_FOLLOW_UP_EVENT],
  );
  const states = new Map(rows.map(row => [row.request_id, toState(row)]));
  return requestIds.map(requestId => states.get(requestId) ?? { requestId, status: "unavailable" });
}
