import { measurementRepository } from '../../lib/repositories/measurements';
import { workspaceReadRepository } from '../../lib/repositories/workspace-read';
import { applicationRepository } from '../../lib/repositories/applications';
import { recordMeasurements } from '../../lib/workspace/measurements';
import { Pool } from 'pg';
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../scripts/neon/migrations';
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from './neon-database';
import { snapshotRepository } from '../../lib/repositories/snapshots';
import { buildSnapshot, loadSnapshotById } from '../../lib/workspace/snapshots';
vi.mock('../../lib/website/checks', () => ({ runWebsiteChecks: () => { throw new Error('fixture forbids website transport'); } }));
describe.runIf(process.env.NEON_INTEGRATION === '1')('Neon snapshot persistence', () => {
 let fixture: NeonDatabaseFixture; let owner: Pool; let runtime: Pool;
 beforeAll(async () => {
  fixture = await startNeonDatabaseFixture('test'); owner = new Pool({ connectionString: fixture.databaseUrl });
  await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");
  await applyMigrations(owner);
  const url = new URL(fixture.databaseUrl); url.username = 'fixture_runtime'; url.password = 'fixture-only'; runtime = new Pool({ connectionString: url.href });
 });
 beforeEach(async () => { await runtime.query('DELETE FROM audit_jobs; DELETE FROM workspaces'); });
 afterAll(async () => { await Promise.all([owner?.end(), runtime?.end()]); fixture?.stop(); });
 async function workspace(slug: string) { return (await runtime.query("INSERT INTO workspaces(slug,market) VALUES($1,'tw') RETURNING id", [slug])).rows[0].id as string; }
 async function job(ws: string | null) {
  const raw = JSON.stringify({ ig: {
   profile: { username: "fixture.tw", followers: 42, following: 10, posts_count: 1 },
   posts: [{ id: "post-1" }], reels: [{ id: "reel-1" }], highlights: [{ id: "highlight-1", title: "Menu" }],
  } });
  const modules = JSON.stringify({ ig: { status: "measured", score: 70, confidence: "high", evidenceCollectedAt: null, limitationCode: null } });
  return (await runtime.query("INSERT INTO audit_jobs(business_name,workspace_id,region,status,raw_data,module_results) VALUES('Fixture',$1,'tw','done',$2,$3) RETURNING id", [ws, raw, modules])).rows[0].id as string;
 }
 it('builds TW metrics and repairs audit on replay without fetching a stored website', async () => {
  const ws = await workspace('one'), id = await job(ws), repo = snapshotRepository(runtime);
  await runtime.query("UPDATE audit_jobs SET website_url='https://example.test' WHERE id=$1", [id]);
  const fetchWebsite = vi.fn(async () => ({ evaluated: 0, passed: 0, results: [] }));
  const snapshot = await buildSnapshot(repo, id, { fetchWebsite });
  expect(snapshot).toMatchObject({ workspaceId: ws, market: 'tw', metrics: { 'ig.followers': 42 } });
  await runtime.query('DELETE FROM audit_events WHERE entity_id=$1', [snapshot.id]);
  expect((await buildSnapshot(repo, id, { fetchWebsite })).id).toBe(snapshot.id);
  expect(fetchWebsite).toHaveBeenCalledTimes(1);
  expect((await runtime.query("SELECT count(*)::int AS n FROM audit_events WHERE entity_id=$1 AND event='snapshot.created'", [snapshot.id])).rows[0].n).toBe(1);
 });
 it('rejects replay of a persisted snapshot and job pointing to a foreign location before website or audit', async () => {
  const ws = await workspace('replay-scope'), foreign = await workspace('replay-foreign'), id = await job(ws);
  const repo = snapshotRepository(runtime), saved = await buildSnapshot(repo, id);
  const loc = (await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES($1,'foreign','Foreign') RETURNING id",[foreign])).rows[0].id;
  await runtime.query('UPDATE audit_jobs SET location_id=$1 WHERE id=$2',[loc,id]);
  await runtime.query('UPDATE scan_snapshots SET location_id=$1 WHERE id=$2',[loc,saved.id]);
  await runtime.query('DELETE FROM audit_events WHERE entity_id=$1',[saved.id]);
  const fetchWebsite = vi.fn(async () => ({ evaluated:0, passed:0, results:[] }));
  await expect(buildSnapshot(repo,id,{fetchWebsite})).rejects.toThrow('snapshot_scope_mismatch');
  expect(fetchWebsite).not.toHaveBeenCalled();
  expect((await runtime.query('SELECT id FROM audit_events WHERE entity_id=$1',[saved.id])).rows).toHaveLength(0);
 });
 it('replays an owned location snapshot and repairs its audit without fetching', async () => {
  const ws=await workspace('owned-replay'), id=await job(ws), repo=snapshotRepository(runtime);
  const loc=(await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES($1,'owned','Owned') RETURNING id",[ws])).rows[0].id;
  await runtime.query('UPDATE audit_jobs SET location_id=$1 WHERE id=$2',[loc,id]);
  const saved=await buildSnapshot(repo,id);
  await runtime.query('DELETE FROM audit_events WHERE entity_id=$1',[saved.id]);
  const fetchWebsite=vi.fn(async () => ({evaluated:0,passed:0,results:[]}));
  expect((await buildSnapshot(repo,id,{fetchWebsite})).id).toBe(saved.id);
  expect(fetchWebsite).not.toHaveBeenCalled();
  expect((await runtime.query('SELECT id FROM audit_events WHERE entity_id=$1',[saved.id])).rows).toHaveLength(1);
 });
 it('uses the supplied connection, including rollback of snapshot and audit', async () => {
  const ws = await workspace('connection'), id = await job(ws), client = await runtime.connect();
  try {
   await client.query('BEGIN');
   const snapshot = await buildSnapshot(snapshotRepository(client), id);
   expect((await client.query('SELECT id FROM scan_snapshots WHERE id=$1', [snapshot.id])).rows).toHaveLength(1);
   expect((await runtime.query('SELECT id FROM scan_snapshots WHERE id=$1', [snapshot.id])).rows).toHaveLength(0);
   await client.query('ROLLBACK');
   expect(await snapshotRepository(runtime).forJob(id)).toBeNull();
  } finally { client.release(); }
 });
 it('distinguishes absent rows, unattached jobs, and SQL failures', async () => {
  const repo = snapshotRepository(runtime);
  expect(await loadSnapshotById(repo, crypto.randomUUID())).toBeNull();
  await expect(buildSnapshot(repo, await job(null))).rejects.toThrow('snapshot_requires_workspace');
  await expect(buildSnapshot(repo, crypto.randomUUID())).rejects.toThrow('snapshot_job_not_found');
  const closed = new Pool({ connectionString: fixture.databaseUrl }); await closed.end();
  await expect(snapshotRepository(closed).forJob(crypto.randomUUID())).rejects.toThrow();
 });
 it('never replays a foreign comparable snapshot through independently valid foreign keys', async () => {
  const ws = await workspace('head'), other = await workspace('other'), repo = snapshotRepository(runtime);
  const baseJob = await job(ws), headJob = await job(ws), foreignJob = await job(other);
  const base = await buildSnapshot(repo, baseJob), foreign = await buildSnapshot(repo, foreignJob);
  await runtime.query('INSERT INTO scan_diffs(base_job_id,head_job_id,comparable) VALUES($1,$2,true)', [baseJob,headJob]);
  const head = await buildSnapshot(repo, headJob);
  await runtime.query('UPDATE scan_snapshots SET comparable_to=$1 WHERE id=$2', [foreign.id,head.id]);
  expect((await buildSnapshot(repo, headJob)).comparableTo).toBe(base.id);
 });
 it('ignores a foreign diff base and rejects forged snapshot workspace and comparable links', async () => {
  const ws = await workspace('scope'), other = await workspace('foreign-scope'), repo = snapshotRepository(runtime);
  const id = await job(ws), foreignJob = await job(other);
  const foreign = await buildSnapshot(repo, foreignJob);
  await runtime.query('INSERT INTO scan_diffs(base_job_id,head_job_id,comparable) VALUES($1,$2,true)', [foreignJob,id]);
  expect(await repo.diff(id)).toBeNull();
  const head = await buildSnapshot(repo,id), row = (await repo.forJob(id))!;
  await expect(repo.save({ ...row, workspace_id: other })).rejects.toThrow('snapshot_scope_mismatch');
  await expect(repo.save({ ...row, comparable_to: foreign.id })).rejects.toThrow('snapshot_scope_mismatch');
  expect(head.comparableTo).toBeNull();
 });

 async function measurementPair(slug: string, baseCount = 1, headCount = 1) {
  const ws = await workspace(slug), repo = snapshotRepository(runtime);
  const loc = (await runtime.query(`INSERT INTO locations(workspace_id,slug,name,place_id)
    VALUES($1,'branch','Fixture','listing') RETURNING id`, [ws])).rows[0].id as string;
  const scan = async (start: string, finish: string, count: number, time: string, replied: boolean) => {
   const raw = { gbp: { reviews_count: count, reviews: [{ time, owner_response: replied ? 'fixture' : null }] } };
   return (await runtime.query(`INSERT INTO audit_jobs(business_name,workspace_id,location_id,place_id,region,status,
     created_at,completed_at,scoring_version,module_results,raw_data)
     VALUES('Fixture',$1,$2,'listing','tw','done',$3,$4,'2026-08-16','{"gbp":{"status":"measured"}}',$5)
     RETURNING id`, [ws,loc,start,finish,raw])).rows[0].id as string;
  };
  const baseJob = await scan('2026-12-09T23:59:00Z','2026-12-10T00:00:00Z',baseCount,'2026-11-28T00:00:00Z',false);
  const headJob = await scan('2026-12-20T00:00:00Z','2026-12-20T00:01:00Z',headCount,'2026-12-18T00:00:00Z',true);
  const base = await buildSnapshot(repo,baseJob,{ persistedOnly: true, now: new Date('2026-12-10T00:00:00Z') });
  await runtime.query(`INSERT INTO scan_diffs(base_job_id,head_job_id,comparable,intersection_modules)
    VALUES($1,$2,true,ARRAY['gbp'])`, [baseJob,headJob]);
  const head = await buildSnapshot(repo,headJob,{ persistedOnly: true, now: new Date('2026-12-20T00:01:00Z') });
  return { ws,loc,repo,base,head,diff: (await repo.diff(headJob))! };
 }

 async function task(ws: string, loc: string | null, template = 'review-response', state = 'in_progress') {
  return (await runtime.query(`INSERT INTO actions(workspace_id,location_id,template_key,title,summary,evidence,
    priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,action_state,created_at)
    VALUES($1,$2,$3,'{}','{}','{}','urgent',1,'[]',10,'Live',gen_random_uuid()::text,$4,'2026-11-20T00:00:00Z')
    RETURNING id`,[ws,loc,template,state])).rows[0].id as string;
 }

 async function version(ws: string, action: string, copiedAt: string | null = null, publishedAt: string | null = null) {
  const id = (await runtime.query(`INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type,
    approval_state,created_at,approved_at,first_exported_at,first_published_at,delivery_state)
    VALUES($1,$2,1,'fixture','user','approved','2026-11-21T00:00:00Z','2026-11-22T00:00:00Z',$3,$4,$5)
    RETURNING id`,[ws,action,copiedAt,publishedAt,publishedAt ? 'published' : copiedAt ? 'exported' : 'export_ready'])).rows[0].id as string;
  if (copiedAt) await runtime.query(`INSERT INTO deliveries(workspace_id,version_id,mode,state,counted,idempotency_key,created_at)
    VALUES($1,$2,'copy','exported',true,gen_random_uuid()::text,$3)`,[ws,id,copiedAt]);
  if (publishedAt) await runtime.query(`INSERT INTO deliveries(workspace_id,version_id,mode,channel,state,counted,
    idempotency_key,target_ref,created_at,verified_at)
    VALUES($1,$2,'publish','google_business','published',$3,gen_random_uuid()::text,gen_random_uuid()::text,$4,$4)`,
    [ws,id,!copiedAt,publishedAt]);
  return id;
 }

 async function assertion(ws: string, action: string, versionId: string | null, at = '2026-12-12T00:00:00Z', retracted: string | null = null) {
  await runtime.query(`INSERT INTO action_applications(workspace_id,action_id,output_version_id,source,asserted_at,retracted_at)
    VALUES($1,$2,$3,'owner_asserted',$4,$5)`,[ws,action,versionId,at,retracted]);
 }

 it('QA09: a Dec 1 Google post copy earns no task measurement for Dec 10–20 review age', async () => {
  const {ws,loc,repo,base,head,diff} = await measurementPair('post-receipt');
  const action = await task(ws,loc,'gbp-post');
  await version(ws,action,'2026-12-01T00:00:00Z');
  expect(await recordMeasurements(measurementRepository(runtime),{headSnapshot:head,diff})).toEqual({comparable:true,recorded:0,skipped:0});
  expect(await workspaceReadRepository(runtime).measurements(ws,action)).toEqual([]);
  expect((await loadSnapshotById(repo,base.id))?.metrics['gbp.days_since_last_review']).toBe(12);
  expect((await loadSnapshotById(repo,head.id))?.metrics['gbp.days_since_last_review']).toBe(2);
  expect((await runtime.query('SELECT mode,counted FROM deliveries WHERE workspace_id=$1',[ws])).rows).toEqual([{mode:'copy',counted:true}]);
 });

 it.each([
  { count: 1, before: 0, delta: 100, fact: 'Observed' },
  { count: 2, before: null, delta: null, fact: 'Unknown' },
 ])('QA10: no application, $fact for a baseline population of $count', async ({count,before,delta,fact}) => {
  const {ws,loc,head,diff} = await measurementPair('control',count);
  const action = await task(ws,loc);
  const repo = measurementRepository(runtime);
  expect((await recordMeasurements(repo,{headSnapshot:head,diff})).recorded).toBe(1);
  expect(await recordMeasurements(repo,{headSnapshot:head,diff})).toEqual({comparable:true,recorded:0,skipped:1});
  const result = await runtime.query(`SELECT fact_type,attribution_basis,before_value::float,after_value::float,delta::float
    FROM action_measurements WHERE action_id=$1`,[action]);
  expect(result.rows).toEqual([{fact_type:fact,attribution_basis:null,before_value:before,after_value:100,delta}]);
 });

 it('QA11: verifies the exact published version despite an older copy, preserving assertions and one result on reload', async () => {
  const {ws,loc,head,diff} = await measurementPair('publication');
  const published = await task(ws,loc), asserted = await task(ws,loc);
  const publishedId = await version(ws,published,'2026-12-01T00:00:00Z','2026-12-15T00:00:00Z');
  await assertion(ws,published,publishedId);
  await assertion(ws,asserted,await version(ws,asserted));
  const repo = measurementRepository(runtime), read = workspaceReadRepository(runtime);
  expect(await applicationRepository(runtime).forActions(ws,[published])).toMatchObject([
    {workspace_id:ws,location_id:loc,action_id:published,output_version_id:publishedId},
  ]);
  expect((await recordMeasurements(repo,{headSnapshot:head,diff})).recorded).toBe(2);
  for (const reload of [1,2]) {
   expect(await read.measurements(ws,published,10,loc),`reload ${reload}`).toMatchObject([
    {fact_type:'Attributed',attribution_basis:'verified',metric_key:'gbp.response_rate_pct'},
   ]);
   expect(await read.measurements(ws,asserted,10,loc)).toMatchObject([{fact_type:'Attributed',attribution_basis:'owner_asserted'}]);
   expect(await recordMeasurements(repo,{headSnapshot:head,diff})).toEqual({comparable:true,recorded:0,skipped:2});
  }
  expect((await runtime.query('SELECT mode,counted FROM deliveries WHERE version_id=$1 ORDER BY mode',[publishedId])).rows)
   .toEqual([{mode:'copy',counted:true},{mode:'publish',counted:false}]);
 });

 it.each(['2026-12-10T00:00:00Z','2026-12-20T00:00:00Z'])('QA11: neither source qualifies exactly at %s', async at => {
  const {ws,loc,head,diff} = await measurementPair('boundaries');
  const action = await task(ws,loc);
  await assertion(ws,action,await version(ws,action,null,at),at);
  await recordMeasurements(measurementRepository(runtime),{headSnapshot:head,diff});
  expect(await workspaceReadRepository(runtime).measurements(ws,action)).toMatchObject([{fact_type:'Observed',attribution_basis:null}]);
 });

 it('QA11: rejects a withdrawn claim, cancelled publication, receipt alone and missing or foreign version and branch', async () => {
  const {ws,loc,head,diff} = await measurementPair('isolation');
  const otherLoc = (await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES($1,'other','Other') RETURNING id",[ws])).rows[0].id;
  const other = await task(ws,otherLoc), unscoped = await task(ws,null);
  const otherVersion = await version(ws,other);
  await assertion(ws,other,otherVersion);
  await assertion(ws,unscoped,await version(ws,unscoped));
  const wrong = await task(ws,loc), missing = await task(ws,loc), withdrawn = await task(ws,loc);
  const cancelled = await task(ws,loc), receipt = await task(ws,loc);
  await assertion(ws,wrong,otherVersion);
  await assertion(ws,missing,null);
  await assertion(ws,withdrawn,await version(ws,withdrawn),'2026-12-11T00:00:00Z','2026-12-13T00:00:00Z');
  const cancelledId = await version(ws,cancelled,null,'2026-12-13T00:00:00Z');
  await runtime.query("UPDATE deliveries SET state='cancelled' WHERE version_id=$1",[cancelledId]);
  await version(ws,receipt,'2026-12-14T00:00:00Z');
  expect(await applicationRepository(runtime).forActions(ws,[wrong,withdrawn])).toEqual([]);
  expect((await recordMeasurements(measurementRepository(runtime),{headSnapshot:head,diff})).recorded).toBe(5);
  const rows = await workspaceReadRepository(runtime).measurements(ws);
  expect(rows.map(row => row.action_id).sort()).toEqual([wrong,missing,withdrawn,cancelled,receipt].sort());
  for (const row of rows) expect(row).toMatchObject({fact_type:'Observed',attribution_basis:null});
 });

 it('QA11: rejects a different stored listing even on the same branch', async () => {
  const {ws,loc,base,head,diff} = await measurementPair('different-listing');
  const action = await task(ws,loc);
  await assertion(ws,action,await version(ws,action));
  await runtime.query("UPDATE audit_jobs SET place_id='different' WHERE id=$1",[base.jobId]);
  expect(await recordMeasurements(measurementRepository(runtime),{headSnapshot:head,diff})).toEqual({comparable:false,recorded:0,skipped:0});
  expect(await workspaceReadRepository(runtime).measurements(ws)).toEqual([]);
 });

 it('records immutable measurements and repairs state only for the latest same-location snapshot', async () => {
  const {ws,loc,repo,head,diff} = await measurementPair('measure',42,64);
  const action = await task(ws,loc,'review-request','completed');
  const measurements = measurementRepository(runtime);
  const transaction = await runtime.connect();
  try {
   await transaction.query('BEGIN');
   expect((await recordMeasurements(measurementRepository(transaction),{headSnapshot:head,diff})).recorded).toBe(1);
   expect((await runtime.query('SELECT id FROM action_measurements WHERE action_id=$1',[action])).rows).toHaveLength(0);
   await transaction.query('ROLLBACK');
  } finally { transaction.release(); }

  expect(await recordMeasurements(measurements,{headSnapshot:head,diff})).toEqual({comparable:true,recorded:1,skipped:0});
  expect((await runtime.query('SELECT fact_type,before_value::float,after_value::float FROM action_measurements WHERE action_id=$1',[action])).rows).toEqual([{fact_type:'Observed',before_value:42,after_value:64}]);
  const otherLocation=(await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES($1,'other','Other') RETURNING id",[ws])).rows[0].id;
  const otherLocationJob=await job(ws);
  await runtime.query("UPDATE audit_jobs SET location_id=$1,completed_at='2027-01-01' WHERE id=$2",[otherLocation,otherLocationJob]);
  await buildSnapshot(repo,otherLocationJob);
  await runtime.query("UPDATE actions SET measurement_state='not_eligible' WHERE id=$1",[action]);
  expect(await recordMeasurements(measurements,{headSnapshot:head,diff})).toEqual({comparable:true,recorded:0,skipped:1});
  expect((await runtime.query('SELECT measurement_state FROM actions WHERE id=$1',[action])).rows[0].measurement_state).toBe('measured');
  const newerJob = await job(ws); await runtime.query("UPDATE audit_jobs SET location_id=$2,completed_at='2026-12-25' WHERE id=$1",[newerJob,loc]); await buildSnapshot(repo,newerJob);
  await runtime.query("UPDATE actions SET measurement_state='insufficient_coverage' WHERE id=$1",[action]);
  await recordMeasurements(measurements,{headSnapshot:head,diff});
  expect((await runtime.query('SELECT measurement_state FROM actions WHERE id=$1',[action])).rows[0].measurement_state).toBe('insufficient_coverage');
  expect((await runtime.query('SELECT count(*)::int AS n FROM action_measurements WHERE action_id=$1',[action])).rows[0].n).toBe(1);
 });

 async function pair(slug: string) {
  const ws=await workspace(slug), repo=snapshotRepository(runtime), baseJob=await job(ws), headJob=await job(ws);
  const base=await buildSnapshot(repo,baseJob);
  await runtime.query('INSERT INTO scan_diffs(base_job_id,head_job_id,comparable) VALUES($1,$2,true)',[baseJob,headJob]);
  const head=await buildSnapshot(repo,headJob), diff=(await repo.diff(headJob))!;
  return {ws,repo,base,head,diff};
 }
 it('rejects a same-workspace comparable snapshot that is not the diff base', async () => {
  const {ws,repo,head}=await pair('wrong-base');
  const wrong=await buildSnapshot(repo,await job(ws));
  await expect(repo.save({... (await repo.forJob(head.jobId))!,comparable_to:wrong.id})).rejects.toThrow('snapshot_scope_mismatch');
 });
 it('denies forged and persisted cross-workspace measurement pairs and wrong diff heads', async () => {
  const {head,diff,base,loc}=await measurementPair('pair-scope'), measurements=measurementRepository(runtime);
  expect((await measurements.base(head,diff))?.id).toBe(base.id);
  const foreign=await buildSnapshot(snapshotRepository(runtime),await job(await workspace('pair-foreign')));
  expect(await measurements.base({...head,comparableTo:foreign.id},diff)).toBeNull();
  expect(await measurements.base(head,{...diff,id:crypto.randomUUID()})).toBeNull();
  const location=(await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES($1,'scoped','Scoped') RETURNING id",[head.workspaceId])).rows[0].id;
  await runtime.query('UPDATE scan_snapshots SET location_id=$1 WHERE id=$2',[location,base.id]);
  expect(await measurements.base(head,diff)).toBeNull();
  await runtime.query('UPDATE scan_snapshots SET location_id=$2 WHERE id=$1',[base.id,loc]);

  expect(await recordMeasurements(measurements,{headSnapshot:head,diff:{...diff,head_job_id:foreign.jobId}})).toEqual({comparable:false,recorded:0,skipped:0});
  await runtime.query('UPDATE scan_snapshots SET workspace_id=$1 WHERE id=$2',[foreign.workspaceId,base.id]);
  expect(await measurements.base(head,diff)).toBeNull();
  await runtime.query('UPDATE scan_snapshots SET workspace_id=$1 WHERE id=$2',[head.workspaceId,base.id]);
  await runtime.query('UPDATE audit_jobs SET workspace_id=$1 WHERE id=$2',[foreign.workspaceId,head.jobId]);
  expect(await measurements.base(head,diff)).toBeNull();
 });
 it('exports returns a version published to Google but never exported, and skips one neither exported nor published', async () => {
  const {ws,head}=await pair('published-only'), repo=measurementRepository(runtime);
  const insertAction=async()=>(await runtime.query(`INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key)
   VALUES($1,'review-response','{}','{}','{}','urgent',1,'[]',10,'Live',gen_random_uuid()::text) RETURNING id`,[ws])).rows[0].id as string;
  const published=await insertAction(), untouched=await insertAction();
  await runtime.query("INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type,first_published_at) VALUES($1,$2,1,'fixture','agent','2026-01-01T00:00:00Z')",[ws,published]);
  await runtime.query("INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type) VALUES($1,$2,1,'fixture','agent')",[ws,untouched]);
  const rows=await repo.exports(head,[published,untouched]);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({action_id:published,first_exported_at:null});
  expect(Date.parse(rows[0].first_published_at!)).toBe(Date.parse('2026-01-01T00:00:00Z'));
 });
 it('excludes mismatched child workspace exports and measurements even with valid independent foreign keys', async () => {
  const {ws,loc,head,base}=await measurementPair('child-scope'), other=await workspace('child-other'), repo=measurementRepository(runtime);
  const action=await task(ws,loc);
  await runtime.query("INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type,first_exported_at) VALUES($1,$2,1,'fixture','agent','2026-01-01')",[other,action]);
  await runtime.query("INSERT INTO action_measurements(workspace_id,action_id,before_snapshot_id,after_snapshot_id,metric_key,fact_type) VALUES($1,$2,$3,$4,'ig.followers','Attributed')",[other,action,base.id,head.id]);
  expect(await repo.exports(head,[action])).toEqual([]);
  expect(await repo.existing(head,[action])).toEqual([]);
  const closed=new Pool({connectionString:fixture.databaseUrl});await closed.end();
  await expect(measurementRepository(closed).latest(head)).rejects.toThrow();
 });

});
