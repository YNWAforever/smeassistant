import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { beforeAll, afterAll, beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { applyMigrations } from '../../scripts/neon/migrations';
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from './neon-database';
import { rescanRepository } from '../../lib/repositories/rescan';
import { workspaceProfileRepository } from '../../lib/repositories/workspace-profile';
import { workspaceReadRepository } from '../../lib/repositories/workspace-read';
import { snapshotRepository } from '../../lib/repositories/snapshots';
import { enqueueRescan, ensureMonthlySchedule } from '../../lib/workspace/rescan';
import { ScanInputConflict } from '../../lib/workspace/location-instagram';
import { admitScanJob, ScanBudgetRefusal } from '../../lib/budgets/scan';
import { currentScanConsentPolicyVersion } from '../../lib/scan/consent';
import { POST as rescan } from '../../app/api/workspaces/[workspaceId]/rescan/route';
const ports=vi.hoisted(()=>({pool:undefined as Pool|undefined, authorize:vi.fn(), limit:vi.fn(), paused:false}));
vi.mock('../../lib/db/client',()=>({getPool:()=>ports.pool,getDatabase:()=>drizzle(ports.pool!)}));
vi.mock('../../lib/auth', () => ({ authorizeWorkspaceRequest: ports.authorize }));
vi.mock('../../lib/security/rate-limit', async original => ({
  ...(await original<typeof import('../../lib/security/rate-limit')>()), enforceRateLimit: ports.limit,
}));
vi.mock('../../lib/budgets/pause', async original => ({
  ...(await original<typeof import('../../lib/budgets/pause')>()), pauseState: () => ({ scans: ports.paused, mail: false, ai: false }),
}));
vi.mock('../../lib/budgets/scan', async original => {
  const budget = await original<typeof import('../../lib/budgets/scan')>();
  return { ...budget, admitScanJob: vi.fn(budget.admitScanJob) };
});
const snapshot={version:2,market:'TW',locale:'zh-TW',businessName:'台北 fixture',industry:'fnb',district:'taipei',objective:'more_leads',placeId:'fixture-place',instagramHandle:'fixture',instagramMatchProvenance:'manual_typed'};
describe.runIf(process.env.NEON_INTEGRATION==='1')('Neon rescan and owner profile persistence',()=>{
 let fixture:NeonDatabaseFixture,owner:Pool,runtime:Pool;
 beforeAll(async()=>{fixture=await startNeonDatabaseFixture('test');owner=new Pool({connectionString:fixture.databaseUrl});await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");await applyMigrations(owner);const url=new URL(fixture.databaseUrl);url.username='fixture_runtime';url.password='fixture-only';runtime=new Pool({connectionString:url.href});ports.pool=runtime;});
 beforeEach(async()=>{vi.stubGlobal('fetch',()=>{throw new Error('transport forbidden');});await runtime.query('DELETE FROM scan_schedules; DELETE FROM audit_jobs; DELETE FROM workspaces; DELETE FROM app_users');});
 afterEach(()=>vi.unstubAllGlobals());
 afterAll(async()=>{await Promise.all([owner?.end(),runtime?.end()]);fixture?.stop();});
 async function setup() {
   vi.clearAllMocks();
   ports.paused = false;
   const ws = (await runtime.query<{ id: string }>("INSERT INTO workspaces(slug,market,tier) VALUES('rescan','tw','paid') RETURNING id")).rows[0].id;
   const loc = (await runtime.query<{ id: string }>("INSERT INTO locations(workspace_id,slug,name,is_primary,place_id) VALUES($1,'main','Main',true,$2) RETURNING id", [ws, snapshot.placeId])).rows[0].id;
   const actor = (await runtime.query<{ id: string }>("INSERT INTO app_users(email) VALUES('actor@example.test') RETURNING id")).rows[0].id;
   await runtime.query("INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) SELECT $1,id,email,'owner',now() FROM app_users WHERE id=$2", [ws, actor]);
   const job = (await runtime.query<{ id: string }>(
     `INSERT INTO audit_jobs(business_name,workspace_id,location_id,status,created_at,input_snapshot,place_id,region,ig_handle)
      VALUES('Fixture',$1,$2,'done','2026-08-15',$3,$4,'tw',$5) RETURNING id`,
     [ws, loc, JSON.stringify(snapshot), snapshot.placeId, snapshot.instagramHandle],
   )).rows[0].id;
   ports.authorize.mockResolvedValue({ ok: true, user: { id: actor } });
   ports.limit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
   return { ws, loc, actor, job };
 }
 it('reads only the newest finished owned location job and distinguishes missing/error',async()=>{const {ws,loc,job}=await setup(),repo=rescanRepository(runtime);await runtime.query("INSERT INTO audit_jobs(business_name,workspace_id,location_id,status) VALUES('New queued',$1,$2,'queued')",[ws,loc]);expect(await repo.latestFinishedJob(ws,loc)).toMatchObject({id:job,input_snapshot:{locale:'zh-TW',market:'TW'}});expect(await repo.latestFinishedJob(crypto.randomUUID(),loc)).toBeNull();expect(await repo.tier(ws)).toBe('paid');expect(await repo.tier(crypto.randomUUID())).toBeNull();const closed=new Pool({connectionString:fixture.databaseUrl});await closed.end();await expect(rescanRepository(closed).latestFinishedJob(ws,loc)).rejects.toThrow();await expect(rescanRepository(closed).tier(ws)).rejects.toThrow();});
 it('enqueues actual TW jobs and server-attributed audit, then monthly schedule once',async()=>{const {ws,loc,actor,job}=await setup(),repo=rescanRepository(runtime);const result=await enqueueRescan(repo,{workspaceId:ws,locationId:loc,actorId:actor,consent:{consentType:'public_evidence',granted:true,policyVersion:'2026-07-28',locale:'en'},locale:'zh-TW',anonymousSessionId:'rescan-session'});expect(result.ok).toBe(true);if(!result.ok)throw new Error('enqueue failed');expect((await runtime.query('SELECT event_name,properties,dedupe_key FROM scan_events WHERE job_id=$1',[result.jobId])).rows).toEqual([{event_name:'scan_started',properties:{market:'TW',locale:'zh-TW'},dedupe_key:'started'}]);expect((await runtime.query('SELECT workspace_id,location_id,parent_job_id,status,region,input_snapshot FROM audit_jobs WHERE id=$1',[result.jobId])).rows[0]).toMatchObject({workspace_id:ws,location_id:loc,parent_job_id:job,status:'queued',region:'tw',input_snapshot:{locale:'zh-TW',market:'TW'}});expect((await runtime.query('SELECT actor_id,payload FROM audit_events WHERE entity_id=$1',[result.jobId])).rows[0]).toMatchObject({actor_id:actor,payload:{locale:'zh-TW',trigger:'rescan',parent_job_id:job}});const input={job:result.sourceJob,workspaceId:ws,actorId:actor,nowIso:'2026-09-06T00:00:00Z'};expect(await ensureMonthlySchedule(repo,input)).toEqual({created:true});expect(await ensureMonthlySchedule(repo,input)).toEqual({created:false,reason:'exists'});expect((await runtime.query('SELECT cadence,anniversary_day,workspace_id,created_by,last_job_id FROM scan_schedules')).rows).toEqual([{cadence:'monthly',anniversary_day:15,workspace_id:ws,created_by:actor,last_job_id:job}]);});
 it('preserves a concurrent unique schedule winner and reports SQL lookup failures',async()=>{const {ws,loc,actor}=await setup(),repo=rescanRepository(runtime),source=(await repo.latestFinishedJob(ws,loc))!;const input={job:source,workspaceId:ws,actorId:actor,nowIso:'2026-09-06T00:00:00Z'};expect(await ensureMonthlySchedule(repo,input)).toEqual({created:true});expect(await ensureMonthlySchedule({...repo,scheduleExists:async()=>false},input)).toEqual({created:false,reason:'exists'});const closed=new Pool({connectionString:fixture.databaseUrl});await closed.end();expect(await ensureMonthlySchedule(rescanRepository(closed),input)).toEqual({created:false,reason:'lookup_failed'});});
 it('updates only the authorized workspace and its primary location', async () => {
   const { ws, loc, actor } = await setup();
   const other = (await runtime.query("INSERT INTO workspaces(slug) VALUES('foreign') RETURNING id")).rows[0].id;
   const secondary = (await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES($1,'secondary','Secondary') RETURNING id", [ws])).rows[0].id;
   const foreign = (await runtime.query("INSERT INTO locations(workspace_id,slug,name,is_primary) VALUES($1,'foreign','Foreign',true) RETURNING id", [other])).rows[0].id;
   const repo = workspaceProfileRepository(runtime);
   const update = { workspaceId: ws, locationId: loc, actorId: actor, expectedRevision: 0, handle: 'taipei', locale: 'zh-TW' };
   expect(await repo.setInstagramHandle(update)).toEqual({ handle: 'taipei', revision: 1 });
   expect(await repo.setInstagramHandle({ ...update, locationId: foreign })).toBeNull();
   expect(await repo.instagramInput(ws, foreign)).toBeNull();
   expect((await runtime.query('SELECT instagram_handle FROM workspaces WHERE id=$1', [ws])).rows[0].instagram_handle).toBe('taipei');
   expect((await runtime.query('SELECT ig_handle FROM locations WHERE id=$1', [loc])).rows[0].ig_handle).toBe('taipei');
   expect((await runtime.query('SELECT ig_handle FROM locations WHERE id=ANY($1::uuid[])', [[secondary, foreign]])).rows).toEqual([{ ig_handle: null }, { ig_handle: null }]);
   expect((await runtime.query('SELECT instagram_handle FROM workspaces WHERE id=$1', [other])).rows[0].instagram_handle).toBeNull();
 });
 // F-13: a retried or double-pressed rescan lands on the scan already queued for
 // that location; it never queues (and pays for) a second one.
 const rescanConsent={consentType:'public_evidence',granted:true,policyVersion:'2026-07-28',locale:'en'} as const;
 const enqueue=(ws:string,loc:string,actor:string)=>enqueueRescan(rescanRepository(runtime),{workspaceId:ws,locationId:loc,actorId:actor,consent:{...rescanConsent},locale:'zh-TW',anonymousSessionId:'rescan-session'});
 const consentBody = { public_evidence_consent: true, consent_policy_version: currentScanConsentPolicyVersion(), locale: 'en' };
 function post(workspaceId: string, locationId: string, body: Record<string, unknown> = consentBody) {
   return rescan(new Request(`https://app.test/api/workspaces/${workspaceId}/rescan`, {
     method: 'POST', body: JSON.stringify({ locationId, ...body }),
   }), { params: Promise.resolve({ workspaceId }) });
 }

 it('retires a queued rescan granted under an old policy before admitting its replacement', async () => {
   const { ws, loc } = await setup();
   const first = await post(ws, loc);
   expect(first.status).toBe(201);
   const { jobId } = await first.json() as { jobId: string };
   await runtime.query(
     `INSERT INTO consent_records(job_id,consent_type,granted,policy_version,locale,recorded_at)
      VALUES($1,'public_evidence',true,'2020-01-01','en',now()+interval '1 minute')`,
     [jobId],
   );
   const fresh = await post(ws, loc);
   expect(fresh.status).toBe(201);
   const replacement = await fresh.json() as { jobId: string };
   expect(replacement.jobId).not.toBe(jobId);
   expect((await runtime.query(
     'SELECT status,failure_category FROM audit_jobs WHERE id=$1', [jobId],
   )).rows[0]).toEqual({ status: 'failed', failure_category: 'consent_policy_stale' });
   expect(await rescanRepository(runtime).inFlightJob(ws, loc)).toBe(replacement.jobId);
 });

 it('QA28 keeps corrected, cleared and never-supplied inputs local and historical snapshots immutable', async () => {
   const { ws, loc, actor, job } = await setup();
   const profiles = workspaceProfileRepository(runtime);
   const scope = { workspaceId: ws, locationId: loc, actorId: actor, locale: 'zh-TW' };
   const save = (handle: string | null, expectedRevision: number) => profiles.setInstagramHandle({ ...scope, handle, expectedRevision });
   const secondary = (await runtime.query<{ id: string }>(
     "INSERT INTO locations(workspace_id,slug,name,place_id) VALUES($1,'east','East','east-place') RETURNING id", [ws],
   )).rows[0].id;
   await runtime.query(
     `INSERT INTO audit_jobs(business_name,workspace_id,location_id,status,region,place_id,input_snapshot)
      VALUES('East',$1,$2,'partial','tw','east-place',$3)`, [ws, secondary, JSON.stringify({ ...snapshot, placeId: 'east-place' })],
   );
   expect(await save('corrected.branch', 0)).toEqual({ handle: 'corrected.branch', revision: 1 });
   expect(await save('corrected.branch', 0)).toEqual({ handle: 'corrected.branch', revision: 1 });
   const corrected = await enqueue(ws, loc, actor);
   if (!corrected.ok) throw new Error(corrected.reason);
   const empty = await enqueue(ws, secondary, actor);
   if (!empty.ok) throw new Error(empty.reason);
   expect(await profiles.instagramInput(ws, secondary)).toEqual({ state: 'never_supplied', handle: null, revision: 0 });
   expect((await runtime.query(
     `SELECT ig_handle IS NULL AND input_snapshot->>'instagramInputState'='never_supplied'
       AND input_snapshot->>'instagramHandle'='' AND input_snapshot->>'instagramInputRevision'='0' AS omitted
      FROM audit_jobs WHERE id=$1`, [empty.jobId],
   )).rows[0].omitted).toBe(true);
   expect(await profiles.setInstagramHandle({ ...scope, locationId: secondary, handle: 'east.branch', expectedRevision: 0 }))
     .toEqual({ handle: 'east.branch', revision: 1 });
   expect((await runtime.query("SELECT instagram_handle='corrected.branch' AS unchanged FROM workspaces WHERE id=$1", [ws])).rows[0].unchanged).toBe(true);
   expect(await save(null, 1)).toEqual({ handle: null, revision: 2 });
   expect(await save(null, 1)).toEqual({ handle: null, revision: 2 });
   await expect(save('corrected.branch', 0)).rejects.toBeInstanceOf(ScanInputConflict);
   expect(await enqueue(ws, loc, actor)).toEqual({ ok: false, reason: 'scan_input_conflict' });
   await runtime.query("UPDATE audit_jobs SET status='done',created_at='2026-09-01' WHERE id=ANY($1::uuid[])", [[corrected.jobId, empty.jobId]]);
   const cleared = await enqueue(ws, loc, actor);
   const east = await enqueue(ws, secondary, actor);
   if (!cleared.ok || !east.ok) throw new Error('branch_admission_failed');
   expect(await profiles.instagramInput(ws, loc)).toEqual({ state: 'cleared', handle: null, revision: 2 });
   expect((await runtime.query('SELECT instagram_handle IS NULL AS cleared FROM workspaces WHERE id=$1', [ws])).rows[0].cleared).toBe(true);
   expect((await runtime.query('SELECT input_snapshot=$2::jsonb AS unchanged FROM audit_jobs WHERE id=$1', [job, JSON.stringify(snapshot)])).rows[0].unchanged).toBe(true);
   expect((await runtime.query(
     `SELECT ig_handle='corrected.branch' AND input_snapshot->>'instagramHandle'=ig_handle
       AND input_snapshot->>'instagramMatchProvenance'='manual_typed'
       AND input_snapshot->>'instagramInputRevision'='1' AND input_snapshot->>'instagramIdentityChanged'='true' AS correct
      FROM audit_jobs WHERE id=$1`, [corrected.jobId],
   )).rows[0].correct).toBe(true);
   expect((await runtime.query(
     `SELECT parent_job_id=$2 AND ig_handle IS NULL AND input_snapshot->>'instagramHandle'=''
       AND input_snapshot->'instagramMatchProvenance'='null'::jsonb AND input_snapshot->>'instagramInputState'='cleared'
       AND input_snapshot->>'instagramInputRevision'='2' AND input_snapshot->>'instagramIdentityChanged'='true' AS cleared
      FROM audit_jobs WHERE id=$1`, [cleared.jobId, corrected.jobId],
   )).rows[0].cleared).toBe(true);
   expect((await runtime.query("SELECT ig_handle='east.branch' AND location_id=$2 AS correct FROM audit_jobs WHERE id=$1", [east.jobId, secondary])).rows[0].correct).toBe(true);
   const pair = (await runtime.query<{ id: string }>(
     `INSERT INTO scan_diffs(base_job_id,head_job_id,comparable,intersection_modules,composite_delta,resolved_findings)
      VALUES($1,$2,true,ARRAY['ig','gbp'],10,ARRAY['ig.profile_clarity','gbp.rating_low']) RETURNING id`,
     [job, corrected.jobId],
   )).rows[0];
   for (const projection of [
     await workspaceReadRepository(runtime).diff(pair.id, ws, corrected.jobId),
     await snapshotRepository(runtime).diff(corrected.jobId),
   ]) expect(projection).toMatchObject({
     intersection_modules: ['gbp'], composite_delta: null, composite_withheld_reason: 'INSTAGRAM_IDENTITY_CHANGED',
     resolved_findings: ['gbp.rating_low'],
   });
   expect((await runtime.query("SELECT composite_delta=10 AS unchanged FROM scan_diffs WHERE id=$1", [pair.id])).rows[0].unchanged).toBe(true);
   expect((await runtime.query(
     `SELECT payload->>'revision' AS revision, payload->>'cleared' AS cleared, payload ? 'handle' AS exposes_handle
      FROM audit_events WHERE workspace_id=$1 AND location_id=$2 AND actor_id=$3 AND event='integration.updated' ORDER BY id`,
     [ws, loc, actor],
   )).rows).toEqual([{ revision: '1', cleared: 'false', exposes_handle: false }, { revision: '2', cleared: 'true', exposes_handle: false }]);
 });

 it('QA28 refuses legacy sync drift and a stale revision even when the same handle comes back', async () => {
   const { ws, loc, actor } = await setup();
   const profiles = workspaceProfileRepository(runtime);
   const save = (handle: string | null, expectedRevision: number) => profiles.setInstagramHandle({
     workspaceId: ws, locationId: loc, actorId: actor, locale: 'en', handle, expectedRevision,
   });
   await runtime.query("UPDATE workspaces SET instagram_handle='unsynced' WHERE id=$1", [ws]);
   expect((await post(ws, loc)).status).toBe(409);
   expect(ports.limit).not.toHaveBeenCalled();
   expect(await enqueue(ws, loc, actor)).toEqual({ ok: false, reason: 'scan_input_conflict' });
   await save('agreed', 0);
   const repo = rescanRepository(runtime);
   const previous = await repo.latestFinishedJob(ws, loc);
   await save(null, 1);
   await runtime.query("UPDATE locations SET ig_handle='stale' WHERE id=$1", [loc]);
   expect(await enqueue(ws, loc, actor)).toEqual({ ok: false, reason: 'scan_input_conflict' });
   expect(await profiles.instagramInput(ws, loc)).toEqual({ state: 'conflict', handle: null, revision: 2 });
   await save('agreed', 2);
   const stale = await enqueueRescan({ ...repo, latestFinishedJob: async () => previous }, {
     workspaceId: ws, locationId: loc, actorId: actor, consent: rescanConsent, anonymousSessionId: 'rescan-session',
   });
   expect(stale).toEqual({ ok: false, reason: 'scan_input_conflict' });
   expect(admitScanJob).not.toHaveBeenCalled();
   expect((await runtime.query('SELECT id FROM audit_jobs WHERE parent_job_id IS NOT NULL')).rows).toHaveLength(0);
   expect((await runtime.query('SELECT id FROM consent_records')).rows).toHaveLength(0);
 });

 it('QA28 rolls back both mirrors and the revision if primary sync or the audit is refused', async () => {
   const { ws, loc, actor } = await setup();
   const repo = workspaceProfileRepository(runtime);
   const update = { workspaceId: ws, locationId: loc, actorId: actor, locale: 'en', handle: 'new.branch', expectedRevision: 0 };
   await owner.query(`CREATE FUNCTION fixture_skip_handle_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END; $$`);
   try {
     for (const [table, event] of [['workspaces', 'UPDATE OF instagram_handle'], ['audit_events', 'INSERT']] as const) {
       await owner.query(`CREATE TRIGGER fixture_handle_failure BEFORE ${event} ON ${table} FOR EACH ROW EXECUTE FUNCTION fixture_skip_handle_write()`);
       try {
         await expect(repo.setInstagramHandle(update)).rejects.toThrow(table === 'workspaces' ? 'scan_input_conflict' : 'audit_insert_failed');
         expect(await repo.instagramInput(ws, loc)).toEqual({ state: 'never_supplied', handle: null, revision: 0 });
         expect((await runtime.query('SELECT id FROM audit_events WHERE workspace_id=$1', [ws])).rows).toHaveLength(0);
       } finally {
         await owner.query(`DROP TRIGGER fixture_handle_failure ON ${table}`);
       }
     }
   } finally {
     await owner.query('DROP FUNCTION fixture_skip_handle_write()');
   }
 });

 it('QA28 serializes two conflicting owner edits at the first revision', async () => {
   const { ws, loc, actor } = await setup();
   const profiles = workspaceProfileRepository(runtime);
   const writes = await Promise.allSettled(['east', 'west'].map(handle => profiles.setInstagramHandle({
     workspaceId: ws, locationId: loc, actorId: actor, locale: 'en', expectedRevision: 0, handle,
   })));
   expect(writes.filter(write => write.status === 'fulfilled')).toHaveLength(1);
   expect(writes.find(write => write.status === 'rejected')?.reason).toBeInstanceOf(ScanInputConflict);
   expect(await profiles.instagramInput(ws, loc)).toMatchObject({ state: 'confirmed', revision: 1 });
   expect((await runtime.query("SELECT id FROM audit_events WHERE event='integration.updated'")).rows).toHaveLength(1);
 });

 it('QA29 admits once and reuses only a current, consented job before spending rate or budget', async () => {
   const { ws, loc, actor } = await setup();
   const first = await post(ws, loc, { ...consentBody, ig_handle: 'ignored', instagramInputRevision: 99 });
   expect(first.status).toBe(201);
   const { jobId } = await first.json();
   const retry = await post(ws, loc);
   expect(retry.status).toBe(200);
   expect(await retry.json()).toEqual({ jobId, existing: true });
   expect((await post(ws, loc, {})).status).toBe(400);
   expect((await post(ws, loc, { ...consentBody, public_evidence_consent: false })).status).toBe(400);
   expect(await (await post(ws, loc, { ...consentBody, consent_policy_version: 'old' })).json()).toEqual({ error: 'consent_policy_stale' });
   expect((await runtime.query('SELECT id FROM audit_jobs WHERE workspace_id=$1 AND parent_job_id IS NOT NULL AND ig_handle IS NULL', [ws])).rows).toHaveLength(1);
   expect((await runtime.query("SELECT granted,policy_version,locale FROM consent_records WHERE job_id=$1 AND consent_type='public_evidence'", [jobId])).rows)
     .toEqual([{ granted: true, policy_version: consentBody.consent_policy_version, locale: 'en' }]);
   await runtime.query(
     `INSERT INTO consent_records(job_id,consent_type,granted,policy_version,locale,recorded_at)
      VALUES($1,'public_evidence',false,$2,'en',now()+interval '1 minute')`, [jobId, consentBody.consent_policy_version],
   );
   expect((await post(ws, loc)).status).toBe(409);
   expect(await enqueue(ws, loc, actor)).toEqual({ ok: false, reason: 'scan_input_conflict' });
   expect(ports.limit).toHaveBeenCalledTimes(1);
   expect(admitScanJob).toHaveBeenCalledTimes(1);
   expect((await runtime.query("SELECT id FROM audit_events WHERE event='scan.queued' AND workspace_id=$1", [ws])).rows).toHaveLength(1);
 });

 it('QA29 refuses fresh requests for stale policy, role, tier, rate, paused scans and spend limits', async () => {
   const { ws, loc } = await setup();
   expect((await post(ws, loc, {})).status).toBe(400);
   expect((await post(ws, loc, { ...consentBody, consent_policy_version: 'old' })).status).toBe(409);
   expect(ports.authorize).not.toHaveBeenCalled();
   ports.authorize.mockResolvedValueOnce({ ok: false, status: 403, code: 'forbidden' });
   expect((await post(ws, loc)).status).toBe(403);
   await runtime.query("UPDATE workspaces SET tier='lite' WHERE id=$1", [ws]);
   expect(await (await post(ws, loc)).json()).toEqual({ error: 'tier_required' });
   await runtime.query("UPDATE workspaces SET tier='paid' WHERE id=$1", [ws]);
   ports.paused = true;
   expect(await (await post(ws, loc)).json()).toEqual({ error: 'paused' });
   ports.paused = false;
   expect(ports.limit).not.toHaveBeenCalled();
   ports.limit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 60 });
   expect((await post(ws, loc)).status).toBe(429);
   expect(admitScanJob).not.toHaveBeenCalled();
   vi.mocked(admitScanJob).mockRejectedValueOnce(new ScanBudgetRefusal('scan_workspace'));
   expect(await (await post(ws, loc)).json()).toEqual({ error: 'workspace_scan_budget_reached' });
   expect((await runtime.query('SELECT id FROM audit_jobs WHERE parent_job_id IS NOT NULL')).rows).toHaveLength(0);
   expect((await runtime.query('SELECT id FROM consent_records')).rows).toHaveLength(0);
   expect((await runtime.query('SELECT id FROM audit_events WHERE workspace_id=$1', [ws])).rows).toHaveLength(0);
 });

 it('QA29 checks paid tier, accepted membership, role and manager location again in the admission transaction', async () => {
   const { ws, loc, actor } = await setup();
   const denied = { ok: false, reason: 'scan_input_conflict' };
   await runtime.query("UPDATE workspaces SET tier='lite' WHERE id=$1", [ws]);
   expect(await enqueue(ws, loc, actor)).toEqual(denied);
   await runtime.query("UPDATE workspaces SET tier='paid' WHERE id=$1", [ws]);
   await runtime.query("UPDATE workspace_members SET role='viewer' WHERE user_id=$1", [actor]);
   expect(await enqueue(ws, loc, actor)).toEqual(denied);
   await runtime.query("UPDATE workspace_members SET role='manager',location_scope=ARRAY[$2::uuid] WHERE user_id=$1", [actor, crypto.randomUUID()]);
   expect(await enqueue(ws, loc, actor)).toEqual(denied);
   await runtime.query("UPDATE workspace_members SET location_scope=ARRAY[$2::uuid],accepted_at=NULL WHERE user_id=$1", [actor, loc]);
   expect(await enqueue(ws, loc, actor)).toEqual(denied);
   await runtime.query("UPDATE workspace_members SET accepted_at=now() WHERE user_id=$1", [actor]);
   expect(await workspaceProfileRepository(runtime).setInstagramHandle({
     workspaceId: ws, locationId: loc, actorId: actor, locale: 'en', expectedRevision: 0, handle: 'forbidden',
   })).toBeNull();
   expect(admitScanJob).not.toHaveBeenCalled();
   expect(await enqueue(ws, loc, actor)).toMatchObject({ ok: true });
   expect(admitScanJob).toHaveBeenCalledTimes(1);
 });
 it('reuses an in-flight rescan for the same location instead of queueing another',async()=>{const {ws,loc,actor,job}=await setup();const first=await enqueue(ws,loc,actor);const again=await enqueue(ws,loc,actor);expect(first.ok&&again.ok).toBe(true);if(!first.ok||!again.ok)throw new Error('enqueue failed');expect(again.jobId).toBe(first.jobId);expect(again.existing).toBe(true);expect((await runtime.query('SELECT id FROM audit_jobs WHERE location_id=$1 AND id<>$2',[loc,job])).rows).toEqual([{id:first.jobId}]);expect((await runtime.query("SELECT id FROM audit_events WHERE event='scan.queued' AND workspace_id=$1",[ws])).rows).toHaveLength(1);expect((await runtime.query('SELECT id FROM consent_records WHERE job_id=$1',[first.jobId])).rows).toHaveLength(1);expect(await rescanRepository(runtime).inFlightJob(ws,loc)).toBe(first.jobId);});
 it('collapses concurrent rescans of one location to one job',async()=>{const {ws,loc,actor,job}=await setup();const results=await Promise.all([1,2,3].map(()=>enqueue(ws,loc,actor)));expect(results.every(r=>r.ok)).toBe(true);expect(new Set(results.map(r=>r.ok?r.jobId:null)).size).toBe(1);expect((await runtime.query('SELECT id FROM audit_jobs WHERE location_id=$1 AND id<>$2',[loc,job])).rows).toHaveLength(1);});
 it('queues a fresh rescan once the previous one is terminal or dead-lettered, but never beside an old queued one',async()=>{const {ws,loc,actor}=await setup();const first=await enqueue(ws,loc,actor);if(!first.ok)throw new Error('enqueue failed');await runtime.query("UPDATE audit_jobs SET status='failed' WHERE id=$1",[first.jobId]);const second=await enqueue(ws,loc,actor);if(!second.ok)throw new Error('enqueue failed');expect(second.jobId).not.toBe(first.jobId);expect(second.existing).toBeUndefined();
  // Review follow-up: any queued job is claimable whatever its age, so a 31-minute-old one is still live and is reused.
  await runtime.query("UPDATE audit_jobs SET created_at=now()-interval '31 minutes' WHERE id=$1",[second.jobId]);const third=await enqueue(ws,loc,actor);if(!third.ok)throw new Error('enqueue failed');expect(third.jobId).toBe(second.jobId);expect(third.existing).toBe(true);
  // A stale in-flight job that used its three attempts is dead-lettered: the lease will not run it again, so a new rescan may be queued.
  await runtime.query("UPDATE audit_jobs SET status='collecting',attempt_count=3,last_attempt_at=now()-interval '31 minutes' WHERE id=$1",[second.jobId]);const fourth=await enqueue(ws,loc,actor);if(!fourth.ok)throw new Error('enqueue failed');expect(fourth.jobId).not.toBe(second.jobId);expect(await rescanRepository(runtime).inFlightJob(crypto.randomUUID(),loc)).toBeNull();});
});
