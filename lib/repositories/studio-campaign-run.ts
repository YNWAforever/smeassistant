import "server-only";
import type { PoolClient } from "pg";
import { marketCurrency } from "../workspace/offer-format";
import { RUN_STALE_AFTER_MS } from "../workspace/run-stale";
import { STUDIO_TURN_LOCK_NAMESPACE } from "../studio/turn-lock";
import { CampaignError, parseCampaignCommand, type CampaignFailure } from "../studio/campaign-command";
import type { CampaignCommand } from "../studio/types";
import { offerRepository } from "./offers";
import { studioRepository } from "./studio";
import { latestCampaignVersion } from "./studio-campaign";

type Db = Pick<PoolClient, "query">;
type Target = { workspaceId: string; locationId: string | null; actorId: string; conversationId: string };
export type RunTarget = { actionId: string; actorId: string; command: CampaignCommand };
type RunState = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "timed_out";

/** A replay is a read of an earlier submission. It never proceeds to start(). */
export class CampaignReplay extends Error {
  constructor(
    readonly runId: string, readonly state: RunState, readonly versionId?: string, readonly versionNo?: number,
    readonly factsNeeded?: string[], readonly failure?: string, readonly usagePending?: boolean,
  ) {
    super("campaign_replay");
    this.name = "CampaignReplay";
  }
}

export async function hasActiveCampaign(db: Db, workspaceId: string, conversationId: string): Promise<boolean> {
  const row = await db.query(
    `SELECT 1 FROM action_runs WHERE workspace_id=$1 AND state IN ('running','queued')
       AND input #>> '{campaign,conversationId}'=$2
       AND coalesce(started_at,created_at)>now()-($3::double precision * interval '1 millisecond') LIMIT 1`,
    [workspaceId, conversationId, RUN_STALE_AFTER_MS],
  );
  return row.rows.length !== 0;
}

/** Recheck the active chat and editor under row locks, including when the actor is its creator. */
export async function lockCampaignChat(db: Db, target: Target) {
  const { workspaceId, conversationId, actorId, locationId } = target;
  const chat = (await db.query<{ created_by: string; location_id: string | null }>(
    "SELECT created_by,location_id FROM studio_conversations WHERE workspace_id=$1 AND id=$2 AND status='active' FOR UPDATE",
    [workspaceId, conversationId],
  )).rows[0];
  if (!chat || chat.location_id !== locationId) throw new CampaignError("conversation_unavailable");
  if (chat.created_by === actorId) return;
  const editor = await db.query(
    "SELECT 1 FROM studio_conversation_members WHERE workspace_id=$1 AND conversation_id=$2 AND user_id=$3 AND role='editor' FOR SHARE",
    [workspaceId, conversationId, actorId],
  );
  if (!editor.rows.length) throw new CampaignError("forbidden");
}

async function lockTarget(client: PoolClient, { actionId, actorId, command }: RunTarget) {
  const scope = (await client.query<{ workspace_id: string }>("SELECT workspace_id FROM actions WHERE id=$1", [actionId])).rows[0];
  if (!scope) throw new CampaignError("forbidden");
  const workspaceId = scope.workspace_id;
  const offers = offerRepository(client);
  const offer = await offers.lock(workspaceId, command.offerId, "share");
  if (!offer) throw new CampaignError("offer_changed");
  const locationId = offer.locationId;
  const member = await offers.lockAccess(workspaceId, actorId, locationId);
  if (!member || !["owner","manager"].includes(member.role) ||
      (member.role === "manager" && member.locationScope && (!locationId || !member.locationScope.includes(locationId)))) {
    throw new CampaignError("forbidden");
  }
  const action = (await client.query<{ offer_id: string | null; location_id: string | null; template_key: string; action_state: string }>(
    "SELECT offer_id,location_id,template_key,action_state FROM actions WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
    [workspaceId, actionId],
  )).rows[0];
  if (!action || action.offer_id !== command.offerId || action.location_id !== locationId ||
      action.template_key !== (command.channel === "instagram" ? "offer-instagram-post" : "offer-google-post")) {
    throw new CampaignError("forbidden");
  }
  const target = { workspaceId, actorId, locationId, conversationId: command.conversationId };
  await lockCampaignChat(client, target);
  return { target, action, member, offer };
}

async function checkCurrent(client: Db, input: RunTarget, locked: Awaited<ReturnType<typeof lockTarget>>, includeBody = false) {
  const { offer, member, action } = locked;
  const { command, actionId } = input;
  if (offer.status !== "confirmed" || !offer.confirmedAt || offer.expired || offer.revision !== command.expectedOfferRevision ||
      (member.market !== "hk" && member.market !== "tw") || (offer.currency !== null && offer.currency !== marketCurrency(member.market)) ||
      ["cancelled","dismissed","expired","completed"].includes(action.action_state)) {
    throw new CampaignError("offer_changed");
  }
  const latest = await latestCampaignVersion(client, offer, actionId, includeBody, input.actorId);
  if ((latest?.ref.versionId ?? null) !== command.baseVersionId) throw new CampaignError("version_conflict");
  // An explicit refinement must still point at current copy. A fresh brief
  // may name a stale head after reconfirmation, solely to guard against races.
  if (command.refinement && latest?.ref.offerRevision !== offer.revision) throw new CampaignError("offer_changed");
  return { offer, baseBody: latest?.body ?? null };
}

/** Read once before preparing evidence, then revalidate inside queue(). */
export async function prepareCampaign(client: PoolClient, input: RunTarget, includeBody = true) {
  const { command, actorId, actionId } = input;
  const locked = await lockTarget(client, input);
  const { workspaceId } = locked.target;
  // Two actions (or chats) can share a request ID. Serialize that ID even
  // when neither row lock overlaps. The bigint namespace is separate from STUD.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`campaign:${workspaceId}:${command.requestId}`]);
  const previous = (await client.query<{
    id: string; state: RunState; same: boolean; version_id: string | null; version_no: number | null;
    facts_needed: string[] | null; error: string | null; usage_pending: boolean;
  }>(`SELECT r.id,r.state,(r.action_id=$2 AND r.requested_by=$3 AND r.input->'campaign'=$5::jsonb) AS same,
              v.id AS version_id,v.version_no,r.output->'facts_needed' AS facts_needed,r.error,
              r.input #>> '{provider_usage,status}' IN ('pending','partial','unknown') AS usage_pending
       FROM action_runs r LEFT JOIN output_versions v ON v.workspace_id=r.workspace_id AND v.action_id=r.action_id AND v.action_run_id=r.id
       WHERE r.workspace_id=$1 AND r.input #>> '{campaign,requestId}'=$4 LIMIT 1`,
  [workspaceId, actionId, actorId, command.requestId, JSON.stringify(command)])).rows[0];
  if (previous) {
    if (!previous.same) throw new CampaignError("request_conflict");
    throw new CampaignReplay(previous.id, previous.state, previous.version_id ?? undefined, previous.version_no ?? undefined,
      previous.facts_needed?.length ? previous.facts_needed : undefined, previous.error ?? undefined, previous.usage_pending);
  }
  return checkCurrent(client, input, locked, includeBody);
}

export async function admitCampaign(client: PoolClient, input: RunTarget) {
  const { command } = input;
  const { offer } = await prepareCampaign(client, input, false);
  const lock = await client.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_xact_lock($1::int,hashtext($2)::int) AS locked",
    [STUDIO_TURN_LOCK_NAMESPACE, command.conversationId],
  );
  if (!lock.rows[0]?.locked || await hasActiveCampaign(client, offer.workspaceId, command.conversationId)) {
    throw new CampaignError("conversation_busy");
  }
}

/** The request marker and the queued run commit together. No draft text enters chat history. */
export async function appendCampaignMarker(client: PoolClient, request: RunTarget, workspaceId: string, runId: string, locale: unknown) {
  const { actorId, actionId, command: { conversationId, requestId, channel } } = request;
  const name = channel === "instagram" ? "Instagram" : "Google";
  const caption = locale === "zh-HK" ? `草擬 ${name} 優惠帖文` :
    locale === "zh-TW" ? `撰寫 ${name} 優惠貼文` : `Prepare a ${name} promotion`;
  await studioRepository(client, work => work(client)).appendMessage({
    workspaceId, conversationId, actorId, role: "user", content: caption,
    parts: [{ kind: "campaign", actionId, runId, requestId }],
  });
}

/** Lock in the same order as admission. A revoked or stale result must still settle its provider usage. */
export async function checkCampaignFinish(client: PoolClient, runId: string, actorId: string): Promise<{
  command: CampaignCommand; refusal?: CampaignFailure;
} | null> {
  const row = (await client.query<{ action_id: string; campaign: unknown }>(
    "SELECT action_id,input->'campaign' AS campaign FROM action_runs WHERE id=$1 AND requested_by=$2 AND input ? 'campaign'",
    [runId, actorId],
  )).rows[0];
  if (!row) return null;
  const command = parseCampaignCommand(row.campaign);
  const input = { actionId: row.action_id, actorId, command };
  try {
    const locked = await lockTarget(client, input);
    await checkCurrent(client, input, locked);
    return { command };
  } catch (error) {
    if (!(error instanceof CampaignError)) throw error;
    return { command, refusal: error.code };
  }
}
