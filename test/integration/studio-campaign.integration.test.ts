import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";
import { withTransaction } from "../../lib/db/transaction";
import { actionRunRepository, artifactRepository, type QueueActionRunInput } from "../../lib/repositories/artifacts";
import { actionMutationRepository } from "../../lib/repositories/action-mutations";
import { studioRepository } from "../../lib/repositories/studio";
import { offerRepository } from "../../lib/repositories/offers";
import { hasActiveCampaign, lockCampaignChat } from "../../lib/repositories/studio-campaign-run";
import { readCampaignStates } from "../../lib/repositories/studio-campaign-state";
import { applicationRepository } from "../../lib/repositories/applications";
import { workspaceReadRepository } from "../../lib/repositories/workspace-read";
import { copyFollowUpRepository } from "../../lib/repositories/copy-follow-up";
import { checkCampaignApproval } from "../../lib/workspace/campaign-approval";
import { STUDIO_TURN_LOCK_NAMESPACE } from "../../lib/studio/turn-lock";
import type { CampaignCommand } from "../../lib/studio/types";
import { runAgentForAction } from "../../lib/workspace/runs";
import { withLockedOffer } from "../../lib/workspace/offer-scope";
import { createVersion } from "../../lib/workspace/versions";

describe.runIf(process.env.NEON_INTEGRATION === "1")("Guided campaign transaction boundaries", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;
  let actorId: string;
  let runs: ReturnType<typeof actionRunRepository>;
  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await applyMigrations(owner);
    const login = new URL(fixture.databaseUrl);
    login.username = "campaign_runtime";
    login.password = randomUUID();
    await owner.query(`CREATE ROLE campaign_runtime LOGIN PASSWORD '${login.password}' IN ROLE sme_app_runtime`);
    runtime = new Pool({ connectionString: login.href });
    runs = actionRunRepository(work => withTransaction(work, runtime));
    actorId = (await runtime.query("INSERT INTO app_users(email) VALUES('campaign@example.test') RETURNING id")).rows[0].id;
  });
  afterAll(async () => {
    await Promise.allSettled([owner?.end(), runtime?.end()]);
    fixture?.stop();
  });

  async function example() {
    const workspaceId = (await runtime.query("INSERT INTO workspaces(slug,market,timezone) VALUES($1,'hk','Asia/Hong_Kong') RETURNING id", [randomUUID()])).rows[0].id as string;
    await runtime.query("INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,'campaign@example.test','owner',now())", [workspaceId, actorId]);
    const chat = await studioRepository(runtime).createConversation({ workspaceId, actorId });
    const offerId = (await runtime.query(
      "INSERT INTO offers(workspace_id,title,details,valid_from,valid_until) VALUES($1,'Lunch','Soup',CURRENT_DATE - 1,CURRENT_DATE + 2) RETURNING id", [workspaceId],
    )).rows[0].id as string;
    await runtime.query("SELECT public.confirm_offer($1,$2,1)", [offerId, actorId]);
    const actionId = (await runtime.query(
      `INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,offer_id)
       VALUES($1,'offer-instagram-post','{}','{}',$4,'low',0,'[]',5,'Beta',$2,$3) RETURNING id`,
      [workspaceId, `offer:${offerId}:offer-instagram-post`, offerId, JSON.stringify({ offer_revision: 1 })],
    )).rows[0].id as string;
    const campaign: CampaignCommand = { requestId: randomUUID(), conversationId: chat.id, channel: "instagram", offerId, expectedOfferRevision: 1, baseVersionId: null, voice: "warm", brief: { goal: "Lunch for colleagues" } };
    const request: QueueActionRunInput = { actionId, actorId, agentKey: "promotion_copy", input: { campaign, offer_revision: 1, offer_id: offerId, locale: "en" }, promptVersion: "fixture", model: null, now: new Date() };
    return { workspaceId, chat, offerId, actionId, campaign, request };
  }

  async function finish(runId: string, repository = runs) {
    return repository.finish({
      runId, actorId, locale: "en", usage: { inputTokens: 15, outputTokens: 12 }, costUsd: 0.003,
      output: { title: "Promotion", body: "Lunch for two", warnings: [], facts_used: [], facts_needed: [], acceptance_criteria: [] },
      offerRevision: 1, finishedAt: new Date(),
    });
  }

  async function scenario() {
    const target = await example();
    const { workspaceId, offerId, actionId, campaign } = target;
    const offers = offerRepository(runtime);
    const offer = await offers.get(workspaceId, offerId);
    const llm = vi.fn(async (_prompt: string) => ({
      text: JSON.stringify({ title: "Lunch", body: `Soup from ${offer!.validFrom} to ${offer!.validUntil}` }),
      usage: { inputTokens: 15, outputTokens: 12 },
    }));
    const submit = (changes: Partial<CampaignCommand> = {}) => runAgentForAction(artifactRepository(runtime), {
      actionId, actorId, membership: { workspaceId, userId: actorId, workspaceSlug: "test", email: "campaign@example.test", role: "owner", locationScope: null },
      locale: "zh-HK", persistence: runs, offers, llm, budgetEnv: {},
      featureEnv: { OFFER_PROMOTIONS_ENABLED: "true" }, campaign: { ...campaign, ...changes },
    });
    return { ...target, submit, llm };
  }

  it("only prompts for a delivered campaign version and carries the mode through a shared deferral", async () => {
    const { submit, workspaceId, actionId, campaign, chat } = await scenario();
    const studio = async () => (await readCampaignStates(
      { workspaceId, conversationId: chat.id, locationId: null }, actorId, [campaign.requestId], runtime,
    ))[0];
    const result = await submit();
    if (!result.versionId) throw new Error("no campaign version");
    const versionId = result.versionId;
    const repository = artifactRepository(runtime);
    const reminders = copyFollowUpRepository(runtime);
    const today = () => workspaceReadRepository(runtime).homeCopyFollowUp(workspaceId, null, null);
    const input = { workspaceId, actorId, actionId, versionId, locale: "en", decision: "pending" as const, mode: "export" as const };
    const reject = { ok: false, error: "version_not_applicable" };
    const ready = await repository.versionScope(versionId);
    expect(ready?.campaign).toBe(true);
    expect(await checkCampaignApproval(ready!, runtime)).toBeNull();
    await repository.approveOutputVersion(versionId, actorId, null);
    try {
      vi.stubEnv("VERCEL", undefined);
      vi.stubEnv("VERCEL_ENV", undefined);
      vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
      vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
      vi.stubEnv("OFFER_PROMOTIONS_ENABLED", "true");
      vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "true");
      vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", workspaceId);
      await expect(reminders.record(input)).resolves.toEqual(reject);
      expect(await repository.exportOutputVersion(versionId, actorId, "export", randomUUID())).toMatchObject({ counted: true });
      await expect(reminders.record({ ...input, mode: "copy" })).resolves.toEqual(reject);
      const pending = await reminders.record(input);
      if (!pending.ok) throw new Error("expected a pending follow-up");
      expect(await today()).toMatchObject({ id: pending.id, versionId, mode: "export" });
      expect(await studio()).toMatchObject({ posting: { status: "pending", id: pending.id, versionId, mode: "export" } });
      vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "false");
      expect(await today()).toBeNull();
      vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "true");
      expect(await repository.exportOutputVersion(versionId, actorId, "copy", randomUUID())).toMatchObject({ counted: false });
      expect(await reminders.record({ ...input, mode: "copy" })).toEqual(pending);
      const later = await reminders.record({ workspaceId, actorId, actionId, versionId, locale: "en", decision: "later", expectedRecordId: pending.id });
      if (!later.ok) throw new Error("expected a deferred reminder");
      expect(await today()).toBeNull();
      expect(await studio()).toMatchObject({ posting: { status: "later", versionId } });
      // The audit log is append-only. Advance the comparison clock in a disposable read, never rewrite it.
      const clock = (minutes: number) => workspaceReadRepository({
        query: (sql: string, args: unknown[]) => runtime.query(sql.replaceAll("now()", "(now() + interval '" + minutes + " minutes')"), args)
      } as Pick<Pool, "query">).homeCopyFollowUp(workspaceId, null, null);
      expect(await clock(1439)).toBeNull();
      expect(await clock(1440)).toMatchObject({ id: later.id, versionId, mode: "export" });
      const applications = applicationRepository(runtime);
      const report = { workspace_id: workspaceId, action_id: actionId, output_version_id: versionId,
        source: "owner_asserted" as const, asserted_by: actorId, note: null, evidence: null };
      expect(await applications.assertApplied(report, new Date().toISOString())).toMatchObject({ ok: true });
      expect(await applications.assertApplied(report, new Date().toISOString())).toMatchObject({ ok: false, reason: "duplicate" });
      expect(await studio()).toMatchObject({ posting: { status: "posted", versionId } });
      expect(await clock(1440)).toBeNull();
      await applications.retract(workspaceId, actionId, actorId, new Date().toISOString());
      expect(await clock(1440)).toBeNull();
      expect(await studio()).toMatchObject({ posting: { status: "unknown", versionId } });
    } finally { vi.unstubAllEnvs(); }
  });

  it("recovers the exact draft, distinguishes a manual edit and rechecks access on every read", async () => {
    const { workspaceId, chat, actionId, campaign, submit } = await scenario();
    const { requestId } = campaign;
    const scope = { workspaceId, conversationId: chat.id, locationId: null };
    const other = await studioRepository(runtime).createConversation({ workspaceId, actorId });
    const load = (conversationId = chat.id) => readCampaignStates({ ...scope, conversationId }, actorId, [requestId], runtime);
    const unavailable = [{ requestId, status: "unavailable" }];
    const result = await submit();
    expect(result.state).toBe("succeeded");
    expect(await load()).toMatchObject([{
      requestId, status: "ready", command: campaign, actionId, runId: result.runId, newerWork: false,
      version: { versionId: result.versionId, versionNo: 1 },
    }]);
    expect(await load(other.id)).toEqual(unavailable);
    expect(await readCampaignStates(scope, randomUUID(), [requestId], runtime)).toEqual(unavailable);
    const edit = await createVersion(artifactRepository(runtime), {
      actionId, actorId, authorType: "user", baseVersionId: result.versionId, body: "A lunch invitation",
    });
    expect(await load()).toMatchObject([{
      status: "ready", version: { versionId: result.versionId }, newerWork: false,
      latestEdit: { versionId: edit.versionId, versionNo: 2, body: "A lunch invitation" },
    }]);
    const changed = await artifactRepository(runtime).versionScope(edit.versionId);
    expect(changed?.campaign).toBe(true);
    expect(await checkCampaignApproval(changed!, runtime)).toBe("offer_conflict");
    await runtime.query("UPDATE workspace_members SET role='viewer' WHERE workspace_id=$1 AND user_id=$2", [workspaceId, actorId]);
    const viewer = await load();
    expect(viewer[0]).toMatchObject({ status: "ready" });
    expect(viewer[0]).not.toHaveProperty("command");
    await runtime.query("UPDATE workspace_members SET accepted_at=NULL WHERE workspace_id=$1 AND user_id=$2", [workspaceId, actorId]);
    expect(await load()).toEqual(unavailable);
  });

  it("same request returns the committed version, even with simultaneous provider submissions", async () => {
    const { submit, llm, chat, actionId, campaign } = await scenario();
    const results = await Promise.all([submit(), submit()]);
    const version = results.find(result => result.versionId);
    expect(version).toMatchObject({ state: "succeeded", versionNo: 1 });
    expect(results[0].runId).toBe(results[1].runId);
    expect(await submit()).toMatchObject({ ...version, replayed: true });
    await expect(submit({ voice: "direct" })).rejects.toMatchObject({ code: "request_conflict" });
    expect(llm).toHaveBeenCalledTimes(1);
    const records = (await runtime.query("SELECT id,input,input_tokens,output_tokens FROM action_runs WHERE action_id=$1", [actionId])).rows;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ id: version!.runId, input_tokens: 15, output_tokens: 12, input: { campaign } });
    expect(Object.keys(records[0].input.provider_usage.attempts)).toHaveLength(1);
    const messages = (await runtime.query("SELECT content,parts FROM studio_messages WHERE conversation_id=$1", [chat.id])).rows;
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toContain("帖文");
    expect(messages[0].parts).toEqual([{ kind: "campaign", actionId, runId: version!.runId, requestId: campaign.requestId }]);
    expect((await runtime.query("SELECT id FROM output_versions WHERE action_id=$1", [actionId])).rows).toEqual([{ id: version!.versionId }]);
    expect((await runtime.query("SELECT provided_inputs FROM actions WHERE id=$1", [actionId])).rows[0].provided_inputs).toEqual({});
  });

  it("refines the saved edit and uses only its ID after offer reconfirmation", async () => {
    const { actionId, offerId, submit, llm } = await scenario();
    const first = await submit();
    const edit = await createVersion(artifactRepository(runtime), {
      actionId, actorId, body: "Handwritten base", authorType: "user", baseVersionId: first.versionId,
    });
    await expect(submit({ requestId: randomUUID() })).rejects.toMatchObject({ code: "version_conflict" });
    await expect(submit({ requestId: randomUUID(), baseVersionId: first.versionId })).rejects.toMatchObject({ code: "version_conflict" });
    const refined = await submit({ requestId: randomUUID(), baseVersionId: edit.versionId, refinement: "Shorter" });
    expect(refined.versionNo).toBe(3);
    expect(llm.mock.calls[1][0]).toContain("Handwritten base");
    await runtime.query("UPDATE offers SET revision=2,status='draft',confirmed_at=NULL,confirmed_by=NULL,details='Salad' WHERE id=$1", [offerId]);
    await runtime.query("SELECT public.confirm_offer($1,$2,2)", [offerId, actorId]);
    const fresh = await submit({ requestId: randomUUID(), expectedOfferRevision: 2, baseVersionId: refined.versionId });
    expect(fresh.versionNo).toBe(4);
    expect(llm.mock.calls[2][0]).toContain("Salad");
    expect(llm.mock.calls[2][0]).not.toContain("Soup");
    expect((await runtime.query("SELECT meta FROM output_versions WHERE id=$1", [fresh.versionId])).rows[0].meta)
      .toMatchObject({ offer_id: offerId, offer_revision: 2 });
    expect((await runtime.query("SELECT payload->>'base_version_id' AS base FROM audit_events WHERE entity_id=$1", [fresh.versionId])).rows)
      .toContainEqual({ base: refined.versionId });
  });

  it("attests the campaign origin through member edits and resets it on a new run", async () => {
    const { submit, actionId, workspaceId } = await scenario();
    const first = await submit();
    const edit = await createVersion(artifactRepository(runtime), {
      actionId, actorId, body: "Member edit", authorType: "user", baseVersionId: first.versionId,
      meta: { campaign_run_id: randomUUID() },
    });
    const next = await submit({ requestId: randomUUID(), baseVersionId: edit.versionId, refinement: "Shorter please" });
    const { rows } = await runtime.query(
      "SELECT meta->>'campaign_run_id' AS origin FROM output_versions WHERE action_id=$1 ORDER BY version_no", [actionId],
    );
    expect(rows.map(row => row.origin)).toEqual([first.runId, first.runId, next.runId]);
    expect(await artifactRepository(runtime).assistantDraft(first.runId, actionId, workspaceId)).toBeNull();
  });

  it("a competing edit during the model call wins and the attempt stays accounted for", async () => {
    const { actionId, submit, llm } = await scenario();
    llm.mockImplementationOnce(async () => {
      await createVersion(artifactRepository(runtime), { actionId, actorId, authorType: "user", body: "Keep this" });
      return { text: JSON.stringify({ facts_needed: ["Unknown contact"] }), usage: { inputTokens: 8, outputTokens: 2 } };
    });
    const result = await submit();
    expect(result).toMatchObject({ state: "failed", error: "version_conflict" });
    expect((await runtime.query("SELECT body FROM output_versions WHERE action_id=$1", [actionId])).rows).toEqual([{ body: "Keep this" }]);
    expect((await runtime.query("SELECT input_tokens,output_tokens FROM action_runs WHERE id=$1", [result.runId])).rows[0])
      .toEqual({ input_tokens: 8, output_tokens: 2 });
  });

  it("asks for missing voice without initializing a brand profile or calling the provider", async () => {
    const { submit, llm, workspaceId } = await scenario();
    const result = await submit({ voice: undefined });
    expect(result).toMatchObject({ state: "succeeded", factsNeeded: ["brand_voice"] });
    expect(llm).not.toHaveBeenCalled();
    expect((await runtime.query("SELECT workspace_id FROM brand_profiles WHERE workspace_id=$1", [workspaceId])).rows).toEqual([]);
  });

  it("recovers unresolved facts without storing the question or warnings in activity", async () => {
    const { submit, llm, workspaceId } = await scenario();
    llm.mockResolvedValueOnce({ text: JSON.stringify({ facts_needed: ["Private booking detail"] }), usage: { inputTokens: 8, outputTokens: 2 } });
    const result = await submit();
    expect(result).toMatchObject({ state: "succeeded", factsNeeded: ["Private booking detail"] });
    expect(result.versionId).toBeUndefined();
    expect(await submit()).toMatchObject({ ...result, replayed: true });
    expect(llm).toHaveBeenCalledTimes(1);
    expect(JSON.stringify((await runtime.query("SELECT payload FROM audit_events WHERE workspace_id=$1", [workspaceId])).rows))
      .not.toContain("Private booking detail");
  });

  it("refuses a request ID reused against another action in the conversation", async () => {
    const { request, campaign, workspaceId, offerId } = await example();
    const runId = await runs.queue(request);
    await runs.start({ runId, actorId, locale: "en" });
    await finish(runId);
    const google = (await runtime.query(
      `INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,offer_id)
       VALUES($1,'offer-google-post','{}','{}','{}','low',0,'[]',5,'Beta',$2,$3) RETURNING id`,
      [workspaceId, `offer:${offerId}:offer-google-post`, offerId],
    )).rows[0].id;
    await expect(runs.queue({ ...request, actionId: google, input: { ...request.input, campaign: { ...campaign, channel: "google" } } }))
      .rejects.toMatchObject({ code: "request_conflict" });
  });

  it("refuses a foreign chat or stale offer before recording work and checks authorization before replay", async () => {
    const { submit, workspaceId, llm } = await scenario();
    const foreign = await example();
    await expect(submit({ conversationId: foreign.chat.id })).rejects.toMatchObject({ code: "conversation_unavailable" });
    await expect(submit({ expectedOfferRevision: 2 })).rejects.toMatchObject({ code: "offer_changed" });
    expect((await runtime.query("SELECT id FROM action_runs WHERE workspace_id=$1", [workspaceId])).rows).toEqual([]);
    expect(llm).not.toHaveBeenCalled();
    await submit();
    await runtime.query("UPDATE workspace_members SET role='viewer' WHERE workspace_id=$1 AND user_id=$2", [workspaceId, actorId]);
    await expect(submit()).rejects.toMatchObject({ code: "forbidden" });
    expect(llm).toHaveBeenCalledTimes(1);
  });

  it("resumes and refreshes a promotion while approval holds the action and waits for the offer", async () => {
    const { workspaceId, actionId, offerId, chat, submit } = await scenario();
    const { versionId } = await submit();
    expect(versionId).toBeDefined();
    // Exercise both evidence refresh and canonicalization of a legacy key.
    await runtime.query(
      "UPDATE actions SET source='owner_objective',evidence='{}',dedupe_key=upper(dedupe_key) WHERE id=$1", [actionId],
    );
    const scope = (await offerRepository(runtime).scope(offerId))!;
    const { reused, approval } = await withLockedOffer(scope, {
      workspaceId, userId: actorId, workspaceSlug: "test", email: "campaign@example.test", role: "owner", locationScope: null,
    }, "promote", async locked => {
      const { client } = locked;
      await lockCampaignChat(client, { workspaceId, locationId: null, actorId, conversationId: chat.id });
      // This is the complete approval RPC on another connection. It cannot
      // finish until this callback returns and releases the offer lock.
      const approval = Promise.allSettled([artifactRepository(runtime).approveOutputVersion(versionId!, actorId, null)]);
      await vi.waitFor(async () => {
        const blocked = await client.query(
          "SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)) LIMIT 1",
        );
        expect(blocked.rows).toHaveLength(1);
      }, { timeout: 5000, interval: 20 });
      const reused = await actionMutationRepository(client).createObjective({
        workspace_id: workspaceId, location_id: null, offer_id: offerId, template_key: "offer-instagram-post",
        evidence: { detail: { en: "Lunch" } },
      }, locked);
      return { reused, approval };
    }, runtime);
    expect(reused).toEqual({ id: actionId, created: false });
    expect(await approval).toMatchObject([{ status: "fulfilled", value: { kind: "approved", version_id: versionId } }]);
    const { rows } = await runtime.query(
      "SELECT a.evidence,a.dedupe_key,v.approval_state FROM actions a JOIN output_versions v ON v.action_id=a.id WHERE a.id=$1", [actionId],
    );
    expect(rows).toEqual([{
      evidence: { detail: { en: "Lunch" }, offer_revision: 1 },
      dedupe_key: `offer:${offerId}:offer-instagram-post`, approval_state: "approved",
    }]);
  });

  it("settles generation without saving when the chat creator removes a shared editor during the provider call", async () => {
    const { workspaceId, actionId, submit, llm } = await scenario();
    const creatorId = (await runtime.query("INSERT INTO app_users(email) VALUES('creator@example.test') RETURNING id")).rows[0].id;
    await runtime.query(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,'creator@example.test','manager',now())",
      [workspaceId, creatorId],
    );
    const studio = studioRepository(runtime, work => withTransaction(work, runtime));
    const chat = await studio.createConversation({ workspaceId, actorId: creatorId });
    const share = { workspaceId, conversationId: chat.id, actorId: creatorId, userId: actorId };
    await studio.addConversationMember({ ...share, role: "editor" });
    const generate = llm.getMockImplementation()!;
    llm.mockImplementationOnce(async prompt => {
      await studio.removeConversationMember(share);
      return generate(prompt);
    });
    const result = await submit({ conversationId: chat.id });
    expect(llm).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ state: "failed", error: "forbidden" });
    const { rows } = await runtime.query(
      `SELECT state,error,output,input_tokens,output_tokens,input #>> '{provider_usage,status}' AS usage
         FROM action_runs WHERE id=$1`, [result.runId],
    );
    expect(rows).toEqual([{ state: "failed", error: "forbidden", output: null, input_tokens: 15, output_tokens: 12, usage: "complete" }]);
    expect((await runtime.query("SELECT id FROM output_versions WHERE action_id=$1", [actionId])).rows).toEqual([]);
    await expect(submit({ conversationId: chat.id })).rejects.toMatchObject({ code: "forbidden" });
    expect(llm).toHaveBeenCalledOnce();
  });

  it("queue and finish coexist with the shared offer lock used by approval", async () => {
    const { request, offerId } = await example();
    const bounded = actionRunRepository(work => withTransaction(async client => {
      await client.query("SET LOCAL lock_timeout='1500ms'");
      return work(client);
    }, runtime));
    await withTransaction(async approver => {
      await approver.query("SELECT id FROM offers WHERE id=$1 FOR SHARE", [offerId]);
      const runId = await bounded.queue(request);
      await bounded.start({ runId, actorId, locale: "en" });
      expect(await finish(runId, bounded)).toMatchObject({ state: "succeeded", versionNo: 1 });
    }, runtime);
  });

  it("settles a database version_conflict raised inside create_output_version", async () => {
    const { request, actionId } = await example();
    const runId = await runs.queue(request);
    await runs.start({ runId, actorId, locale: "en" });
    await owner.query(`CREATE FUNCTION campaign_conflict() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'version_conflict'; END $$;
      CREATE TRIGGER campaign_conflict BEFORE INSERT ON output_versions FOR EACH ROW
        WHEN (NEW.action_id='${actionId}') EXECUTE FUNCTION campaign_conflict()`);
    expect(await finish(runId)).toMatchObject({ state: "failed", error: "version_conflict" });
    expect((await runtime.query("SELECT state,input_tokens,output_tokens,cost_usd::float8 AS cost FROM action_runs WHERE id=$1", [runId])).rows[0])
      .toEqual({ state: "failed", input_tokens: 15, output_tokens: 12, cost: 0.003 });
    expect((await runtime.query("SELECT id FROM output_versions WHERE action_id=$1", [actionId])).rows).toEqual([]);
  });

  it("uses the ordinary turn lock and stops blocking the chat when a run goes stale", async () => {
    const { workspaceId, chat, request, campaign } = await example();
    await withTransaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock($1::int,hashtext($2)::int)", [STUDIO_TURN_LOCK_NAMESPACE, chat.id]);
      await expect(runs.queue(request)).rejects.toMatchObject({ code: "conversation_busy" });
    }, runtime);
    const runId = await runs.queue(request);
    expect(await hasActiveCampaign(runtime, workspaceId, chat.id)).toBe(true);
    await expect(runs.queue({ ...request, input: { ...request.input, campaign: { ...campaign, requestId: randomUUID() } } }))
      .rejects.toMatchObject({ code: "conversation_busy" });
    await runtime.query("UPDATE action_runs SET created_at=now()-interval '6 minutes' WHERE id=$1", [runId]);
    expect(await hasActiveCampaign(runtime, workspaceId, chat.id)).toBe(false);
  });

  it("serializes simultaneous submissions and replays a committed result without another queue entry", async () => {
    const { workspaceId, chat, actionId, request, campaign } = await example();
    const results = await Promise.allSettled([runs.queue(request), runs.queue(request)]);
    const started = results.find(r => r.status === "fulfilled");
    if (!started) throw new Error("queue never started");
    const runId = started.value;
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    await runs.start({ runId, actorId, locale: "en" });
    const result = await finish(runId);
    expect(result).toMatchObject({ state: "succeeded", versionNo: 1 });
    await expect(runs.queue(request)).rejects.toMatchObject({ name: "CampaignReplay", runId });
    await expect(runs.queue({ ...request, input: { ...request.input, campaign: { ...campaign, brief: { goal: "Different" } } } })).rejects.toMatchObject({ code: "request_conflict" });
    expect((await runtime.query("SELECT id FROM action_runs WHERE action_id=$1", [actionId])).rows).toEqual([{ id: runId }]);
    const messages = (await runtime.query("SELECT content, parts FROM studio_messages WHERE workspace_id=$1 AND conversation_id=$2", [workspaceId, chat.id])).rows;
    expect(messages).toHaveLength(1);
    expect(messages[0].parts).toContainEqual({ kind: "campaign", runId, actionId, requestId: campaign.requestId });
    expect(JSON.stringify(messages)).not.toContain(campaign.brief.goal);
    expect((await runtime.query("SELECT version_no FROM output_versions WHERE action_id=$1", [actionId])).rows).toEqual([{ version_no: 1 }]);
  });

  it.each(["archive", "revoke", "edit", "offer"] as const)("settles usage without superseding current work after %s", async change => {
    const { workspaceId, chat, actionId, offerId, request } = await example();
    const runId = await runs.queue(request);
    await runs.start({ runId, actorId, locale: "en" });
    if (change === "archive") await runtime.query("UPDATE studio_conversations SET status='archived' WHERE id=$1", [chat.id]);
    if (change === "revoke") await runtime.query("UPDATE workspace_members SET role='viewer' WHERE workspace_id=$1 AND user_id=$2", [workspaceId, actorId]);
    if (change === "edit") await createVersion(artifactRepository(runtime), { actionId, actorId, body: "Newer edit", authorType: "user" });
    if (change === "offer") await runtime.query("UPDATE offers SET revision=revision+1 WHERE id=$1", [offerId]);
    expect(await finish(runId)).toMatchObject({ state: "failed" });
    const row = (await runtime.query("SELECT state,input_tokens,output_tokens FROM action_runs WHERE id=$1", [runId])).rows[0];
    expect(row).toMatchObject({ state: "failed", input_tokens: 15, output_tokens: 12 });
    expect((await runtime.query("SELECT body FROM output_versions WHERE action_id=$1", [actionId])).rows).toEqual(change === "edit" ? [{ body: "Newer edit" }] : []);
  });
});
