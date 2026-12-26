import "server-only";
import type { Pool } from "pg";
import { getPool } from "../db/client";
import { withTransaction } from "../db/transaction";
import { slugify, uniqueWorkspaceSlug, uniqueLocationSlug } from "../workspace/slug";
import type { ClaimMembership } from "../workspace/claim-destination";

type Executor = Pick<Pool, "query">;
const jobColumns = "id,workspace_id,location_id,share_slug,business_name,industry,district,region,place_id,ig_handle,website_url,input_snapshot,module_results,status";

export interface ClaimJob {
 id:string; workspace_id:string|null; location_id:string|null; share_slug:string; business_name:string;
 industry:string|null; district:string|null; region:string; place_id:string|null;
 ig_handle:string|null; website_url:string|null; input_snapshot:Record<string,unknown>|null;
 module_results:Record<string,unknown>|null; status:string;
}
export interface OwnerWorkspaceInput {ownerUserId:string;ownerEmail:string;businessName:string|null;industry:string|null;district:string|null;market:string|null}
export interface GoogleConnectionInput {workspaceId:string;accountRef?:string|null;accessTokenEncrypted:string;refreshTokenEncrypted:string;scopes:string[];expiresAt:string|null}

/** App-owned claim stores. Provider calls and identity verification stay outside. */
export const claimsRepository = {
 async jobBySlug(slug:string,executor?:Executor):Promise<ClaimJob|null> {
  return (await (executor ?? getPool()).query<ClaimJob>(`SELECT ${jobColumns} FROM audit_jobs WHERE share_slug=$1${executor ? " FOR UPDATE" : ""}`,[slug])).rows[0]??null;
 },
 async hasActiveGoogleConnection(workspaceId:string):Promise<boolean> {
  return Boolean((await getPool().query("SELECT id FROM oauth_connections WHERE workspace_id=$1 AND provider='google_gbp' AND status='active' LIMIT 1",[workspaceId])).rows.length);
 },
 async jobById(id:string,executor?:Executor):Promise<ClaimJob|null> {
  return (await (executor ?? getPool()).query<ClaimJob>(`SELECT ${jobColumns} FROM audit_jobs WHERE id=$1${executor ? " FOR UPDATE" : ""}`,[id])).rows[0]??null;
 },
 async claimMemberships(userId:string,executor?:Executor):Promise<ClaimMembership[]> {
  const db = executor ?? getPool();
  const lock = executor ? " FOR UPDATE" : "";
  if (executor && !(await db.query("SELECT id FROM app_users WHERE id=$1 FOR UPDATE",[userId])).rows.length) {
   throw new Error("claim_identity_unavailable");
  }
  const members = (await db.query<Omit<ClaimMembership,"locations"|"connection">>(
   `SELECT m.id,m.workspace_id,m.accepted_at::text,m.role,m.location_scope,
           w.market,w.tier,w.business_name,w.is_demo,w.is_internal
      FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
     WHERE m.user_id=$1 ORDER BY w.id,m.id${lock}`, [userId],
  )).rows;
  if (!members.length) return [];
  const ids = members.map(member => member.workspace_id);
  const locations = (await db.query<ClaimMembership["locations"][number] & {workspace_id:string}>(
   `SELECT workspace_id,id,name,place_id,is_primary FROM locations WHERE workspace_id=ANY($1::uuid[]) ORDER BY id${lock}`, [ids],
  )).rows;
  const connections = (await db.query<NonNullable<ClaimMembership["connection"]> & {workspace_id:string}>(
   `SELECT workspace_id,id,account_ref FROM oauth_connections WHERE workspace_id=ANY($1::uuid[]) AND provider='google_gbp' AND status='active' ORDER BY id${lock}`, [ids],
  )).rows;
  return members.map(member => ({
   ...member,
   locations: locations.filter(row => row.workspace_id === member.workspace_id),
   connection: connections.find(row => row.workspace_id === member.workspace_id) ?? null,
  }));
 },
 async recordMerchantClaimEvent(input:{job_id:string;workspace_id:string;matched_location_id:string;claimed_by_user_id:string},executor:Executor):Promise<void> {
  const result = await executor.query("INSERT INTO workspace_claim_events(job_id,workspace_id,matched_location_id,claimed_by_user_id) VALUES($1,$2,$3,$4)",[input.job_id,input.workspace_id,input.matched_location_id,input.claimed_by_user_id]);
  if (result.rowCount !== 1) throw new Error("claim_event_failed");
 },
 /**
  * `db` lets a caller run this inside its own transaction (the operator
  * assignment path). Omitted, it opens its own, which is what the OAuth claim
  * callback and the sign-in completion port have always done.
  *
  * Nesting is safe and slightly stronger: pg_advisory_xact_lock is scoped to
  * the surrounding transaction, so when a caller supplies one the slug lock is
  * held until THEIR commit rather than released early.
  */
 async createWorkspaceWithOwner(input:OwnerWorkspaceInput,db?:Pick<Pool,"query">):Promise<{id:string;slug:string}> {
  const run = async (client:Pick<Pool,"query">) => {
   const base=slugify(input.businessName??"workspace");
   // Serialize the slug namespace; the persisted unique index is the final guard.
   await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`workspace-slug:${base}`]);
   const slug=await uniqueWorkspaceSlug(client,base);
   const row=(await client.query<{id:string;slug:string}>("INSERT INTO workspaces(business_name,industry,district,market,slug) VALUES($1,$2,$3,$4,$5) RETURNING id,slug",[input.businessName,input.industry,input.district,input.market==="tw"?"tw":"hk",slug])).rows[0];
   await client.query("INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,'owner',now())",[row.id,input.ownerUserId,input.ownerEmail]);
   return row;
  };
  return db ? run(db) : withTransaction(run);
 },
 async attachJob(jobId:string,workspaceId:string,db:Pick<Pool,"query">=getPool()):Promise<boolean> {
  return Boolean((await db.query("UPDATE audit_jobs SET workspace_id=$2 WHERE id=$1 AND workspace_id IS NULL AND location_id IS NULL RETURNING id",[jobId,workspaceId])).rows.length);
 },
 async attachLocation(jobId:string,locationId:string,db:Executor):Promise<void> {
  const result = await db.query(`UPDATE audit_jobs AS job SET location_id=$2
    WHERE job.id=$1 AND (job.location_id IS NULL OR job.location_id=$2)
    AND EXISTS (SELECT 1 FROM locations l WHERE l.id=$2 AND l.workspace_id=job.workspace_id)`,[jobId,locationId]);
  if (result.rowCount !== 1) throw new Error("claim_location_failed");
 },
 /**
  * Mail eligibility only: may this address be sent a sign-in link for this
  * report? It never grants workspace access or ownership -- that stays
  * Google-verified or staff-assigned (guardrail 15).
  *
  * The grant branch exists because POST /api/report-access/unlock only writes
  * leads.email when the chosen contact channel IS email; a merchant who
  * unlocked over WhatsApp, LINE or phone has their address on the viewer
  * grant's email_normalized instead. Matching only leads.email dead-ended
  * exactly those merchants when they later asked for a sign-in link from
  * another device -- the request returned the same uniform {ok:true} as an
  * unknown address, so nothing was ever sent and nothing explained why.
  */
 async isLeadRecipient(slug:string,email:string):Promise<boolean> {
  return Boolean((await getPool().query(`SELECT 1 FROM audit_jobs j WHERE j.share_slug=$1 AND (
    EXISTS (SELECT 1 FROM leads l WHERE l.job_id=j.id AND lower(l.email)=lower($2))
    OR EXISTS (SELECT 1 FROM report_access_grants g WHERE g.job_id=j.id AND g.email_normalized IS NOT NULL AND lower(g.email_normalized)=lower($2) AND g.revoked_at IS NULL)
  ) LIMIT 1`,[slug,email])).rows.length);
 },
 async recordAccessRequest(jobId:string,userId:string):Promise<void> {
  await getPool().query("INSERT INTO workspace_access_requests(job_id,user_id) VALUES($1,$2) ON CONFLICT (job_id,user_id) WHERE resolved_at IS NULL DO NOTHING",[jobId,userId]);
 },
 /**
  * Withdraws the workspace's Google Business Profile connection. Returns false
  * when there was no active one, so a double-click is a no-op rather than an
  * error.
  *
  * Takes the same workspace lock as `replaceGoogleConnection`, so a disconnect
  * racing a reconnect serialises instead of interleaving -- without it the two
  * could both believe they hold the `status='active'` slot that
  * `oauth_connections_active_provider_key` allows only one row to occupy.
  *
  * The ciphertext is overwritten rather than nulled because
  * `access_token_encrypted` is NOT NULL; either way the stored credential is
  * destroyed. These tokens are no longer write-only:
  * `lib/publishing/connection.ts` (`withGbpAccessToken`) is the one reader that
  * unseals them, and it reads only the `status='active'` row, so a revoked row
  * is never read back. The row itself is kept, not deleted: it is the provenance of a connection that once existed, and
  * `status='revoked'` is what the reconnect prompt keys on.
  */
 async disconnectGoogleConnection(workspaceId:string):Promise<boolean> {
  return withTransaction(async db => {
   await db.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE",[workspaceId]);
   const result=await db.query("UPDATE oauth_connections SET status='revoked',access_token_encrypted='',refresh_token_encrypted=NULL,updated_at=now() WHERE workspace_id=$1 AND provider='google_gbp' AND (status IN ('active','expired','error') OR access_token_encrypted <> '' OR refresh_token_encrypted IS NOT NULL)",[workspaceId]);
   return (result.rowCount??0)>0;
  });
 },
 async replaceGoogleConnection(input:GoogleConnectionInput,executor?:Executor):Promise<string> {
  const replace = async (db:Executor) => {
   // The old credential survives any insert/revoke/promote failure.
   await db.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE",[input.workspaceId]);
   await db.query("UPDATE oauth_connections SET status='revoked',access_token_encrypted='',refresh_token_encrypted=NULL,updated_at=now() WHERE workspace_id=$1 AND provider='google_gbp' AND (status IN ('active','expired','error') OR access_token_encrypted <> '' OR refresh_token_encrypted IS NOT NULL)",[input.workspaceId]);
   const row=(await db.query<{id:string}>("INSERT INTO oauth_connections(workspace_id,provider,account_ref,access_token_encrypted,refresh_token_encrypted,scopes,expires_at,status) VALUES($1,'google_gbp',$2,$3,$4,$5,$6,'expired') RETURNING id",[input.workspaceId,input.accountRef??null,input.accessTokenEncrypted,input.refreshTokenEncrypted,input.scopes,input.expiresAt])).rows[0];
   const promoted = await db.query("UPDATE oauth_connections SET status='active',updated_at=now() WHERE id=$1 AND status='expired'",[row.id]);
   if (promoted.rowCount !== 1) throw new Error("connection_promotion_failed");
   // The "reconnect Google" action is only derived on a snapshot build, so without
   // this it stayed open after a successful connect until the next scan (never, on
   // the lite tier). Same transaction: it closes exactly when the connection is live.
   await db.query("UPDATE actions SET action_state='completed',completed_at=now(),updated_at=now() WHERE workspace_id=$1 AND template_key='google-reconnect' AND action_state NOT IN ('completed','dismissed','cancelled','expired')",[input.workspaceId]);
   return row.id;
  };
  return executor ? replace(executor) : withTransaction(replace);
 },
};

export interface LocationFields {name:string;address:string|null;district:string|null;place_id:string|null;ig_handle:string|null;website_url:string|null}
/** `workspace_id` is nullable because a pre-assignment access request has no workspace yet; the SQL column always allowed it. */
export interface ClaimAuditEvent {workspace_id:string|null;location_id?:string|null;actor_type:string;actor_id?:string|null;event:string;entity_type?:string|null;entity_id?:string|null;payload:Record<string,unknown>}

/** Best-effort audit persistence after the business mutation has succeeded. */
/** Strict insert: throws when the row is not written. */
export async function insertAuditEvent(input:ClaimAuditEvent, executor?:Pick<Pool,"query">):Promise<void> {
 const result = await (executor ?? getPool()).query("INSERT INTO audit_events(workspace_id,location_id,actor_type,actor_id,event,entity_type,entity_id,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[input.workspace_id,input.location_id??null,input.actor_type,input.actor_id??null,input.event,input.entity_type??null,input.entity_id??null,input.payload]);
 if (result.rowCount !== 1) throw new Error("audit_insert_failed");
}

export async function recordClaimAuditEvent(input:ClaimAuditEvent, executor?:Pick<Pool,"query">):Promise<void> {
 try {
  await insertAuditEvent(input, executor);
 } catch { console.error("[workspace/audit] event not recorded",{category:"audit_insert_failed",event:input.event}); }
}

/** Idempotent completion writes; never attaches a job or grants membership. */
function completionStore(executor?:Executor) {
 const db = () => executor ?? getPool();
 const lock = executor ? " FOR UPDATE" : "";
 return {
 job: (slug:string) => claimsRepository.jobBySlug(slug,executor),
 async membership(userId:string,workspaceId:string) {
  return (await db().query<{role:string;location_scope:string[]|null}>(`SELECT role,location_scope FROM workspace_members WHERE user_id=$1 AND workspace_id=$2 AND accepted_at IS NOT NULL LIMIT 1${lock}`,[userId,workspaceId])).rows[0]??null;
 },
 async workspace(workspaceId:string) {
  return (await db().query<{id:string;slug:string|null;tier:"lite"|"paid";timezone:string;market:string|null}>(`SELECT id,slug,tier,timezone,market FROM workspaces WHERE id=$1 AND NOT is_demo AND NOT is_internal${lock}`,[workspaceId])).rows[0]??null;
 },
 async workspaceSlug(base:string):Promise<string> {
  return uniqueWorkspaceSlug(db(),base);
 },
 async locationSlug(workspaceId:string,base:string):Promise<string> {
  return uniqueLocationSlug(db(),workspaceId,base);
 },
 async updateWorkspace(id:string,fields:{business_name:string;timezone:string;market:string;slug?:string}):Promise<void> {
  const result = await db().query("UPDATE workspaces SET business_name=$2,timezone=$3,market=$4,slug=coalesce(nullif(slug,''),$5) WHERE id=$1 AND (market IS NULL OR market=$4)",[id,fields.business_name,fields.timezone,fields.market,fields.slug??null]);
  if (result.rowCount !== 1) throw new Error("claim_workspace_failed");
 },
 /**
  * `place_id` comes back with the row because the claim must decide whether the
  * job it is completing describes THIS location or a different shop. It used to
  * take the primary row unconditionally and rewrite its identity.
  */
 async primaryLocation(workspaceId:string):Promise<{id:string;place_id:string|null}|null> {
  return (await db().query<{id:string;place_id:string|null}>(`SELECT id,place_id FROM locations WHERE workspace_id=$1 AND is_primary=true ORDER BY created_at,id${lock}`,[workspaceId])).rows[0]??null;
 },
 /** Workspace-scoped on purpose: a job's location_id is only usable while that location is still this workspace's. */
 async location(workspaceId:string,locationId:string):Promise<{id:string;place_id:string|null;is_primary:boolean;district:string|null;ig_handle:string|null;website_url:string|null}|null> {
  return (await db().query<{id:string;place_id:string|null;is_primary:boolean;district:string|null;ig_handle:string|null;website_url:string|null}>(`SELECT id,place_id,is_primary,district,ig_handle,website_url FROM locations WHERE id=$1 AND workspace_id=$2${lock}`,[locationId,workspaceId])).rows[0]??null;
 },
 async hasOtherLocation(workspaceId:string,locationId:string|null):Promise<boolean> {
  return (await db().query(`SELECT id FROM locations WHERE workspace_id=$1 AND id IS DISTINCT FROM $2::uuid LIMIT 1${lock}`,[workspaceId,locationId])).rows.length > 0;
 },
 async updateLocation(id:string,fields:LocationFields):Promise<void> {
  const result = await db().query(`UPDATE locations SET name=$2,address=$3,district=$4,place_id=$5,website_url=$7,
    ig_handle=CASE WHEN EXISTS (SELECT 1 FROM location_scan_inputs i WHERE i.location_id=locations.id) THEN ig_handle ELSE $6 END
    WHERE id=$1 AND place_id IS NOT DISTINCT FROM $5`,[id,fields.name,fields.address,fields.district,fields.place_id,fields.ig_handle,fields.website_url]);
  if (result.rowCount !== 1) throw new Error("claim_listing_changed");
 },
 /** `is_primary` is a parameter now: a workspace's second location is a real, non-primary row, not a rewrite of the first. */
 async insertLocation(fields:LocationFields & {workspace_id:string;slug:string;is_primary:boolean}):Promise<{id:string}> {
  return (await db().query<{id:string}>("INSERT INTO locations(workspace_id,slug,is_primary,name,address,district,place_id,ig_handle,website_url) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",[fields.workspace_id,fields.slug,fields.is_primary,fields.name,fields.address,fields.district,fields.place_id,fields.ig_handle,fields.website_url])).rows[0];
 },
 attachLocation: (jobId:string,locationId:string) => claimsRepository.attachLocation(jobId,locationId,db()),
 /**
  * Seeds the brand profile at claim time. `brand` carries what the owner
  * actually typed in onboarding step 4 -- previously those fields were POSTed
  * and silently discarded, leaving an empty default row, so the owner filled in
  * a voice and approved claims that went nowhere. ON CONFLICT DO NOTHING still
  * means a re-run never overwrites a brand the owner has since edited.
  */
 async ensureBrand(workspaceId:string,brand?:{voice?:string|null;approvedClaims?:string[]|null}):Promise<void> {
  await db().query(
   "INSERT INTO brand_profiles(workspace_id,voice,approved_claims) VALUES($1,coalesce($2,'warm'),coalesce($3::text[],'{}'::text[])) ON CONFLICT(workspace_id) DO NOTHING",
   [workspaceId,brand?.voice??null,brand?.approvedClaims?.length?brand.approvedClaims:null],
  );
 },
  async ensureUsage(input:{workspace_id:string;period:string}):Promise<void> {
   await db().query(`INSERT INTO workspace_usage(workspace_id,period,allowance)
    SELECT w.id,$2::text,CASE WHEN w.tier='paid' THEN NULL ELSE 3 END FROM workspaces w WHERE w.id=$1
    ON CONFLICT(workspace_id,period) DO NOTHING`,[input.workspace_id,input.period]);
 },
 async hasClaimEvent(jobId:string,workspaceId:string):Promise<boolean> {
  return Boolean((await db().query("SELECT id FROM audit_events WHERE event='workspace.claimed' AND entity_type='audit_job' AND entity_id=$1 AND workspace_id=$2 LIMIT 1",[jobId,workspaceId])).rows.length);
 },
 auditEvent: (input:ClaimAuditEvent) => insertAuditEvent(input,db()),
 };
}
export type ClaimCompletionWriter = ReturnType<typeof completionStore>;
export const claimCompletionStore = {
 ...completionStore(),
 transaction<Result>(run:(writer:ClaimCompletionWriter)=>Promise<Result>):Promise<Result> {
  return withTransaction(client => run(completionStore(client)));
 },
};
export type ClaimCompletionStore = typeof claimCompletionStore;
