import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";
import { withTransaction } from "../../lib/db/transaction";
import { pilotAiLedger, recordPilotAiBaseline } from "../../lib/repositories/pilot-ai-ledger";
import { pilotAiBucketKey, pilotAiBudgetDigest } from "../../lib/studio/pilot-ai";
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

  it("retains the protected preview counter and enforces its 20-attempt ceiling", async () => {
    const id = randomUUID();
    const key = pilotAiBucketKey(id);
    const workspaceId = (await runtime.query("INSERT INTO workspaces(slug,market,timezone) VALUES($1,'hk','Asia/Hong_Kong') RETURNING id", [randomUUID()])).rows[0].id as string;
    await runtime.query(
      "INSERT INTO rate_limit_buckets(bucket_key, window_started_at, request_count, updated_at, expires_at) VALUES($1, now(), 19, now(), 'infinity')", [key],
    );
    expect(await recordPilotAiBaseline(runtime, { bucketKey: key, expectedCount: 19, evidenceDigest: "c".repeat(64), operatorCode: "IT-01" })).toEqual({ ok: true });
    const ledger = pilotAiLedger(runtime);
    const policy = {
      state: "active" as const,
      bucketKey: key,
      budgetDigest: pilotAiBudgetDigest(key),
      allowedWorkspaceIds: [workspaceId],
      ownerMaxReservations: 20,
      sessionId: randomUUID(),
      sessionMaxReservations: 3,
    };
    const scope = { workspaceId, actorId, purpose: "studio_answer" as const, conversationId: randomUUID(), providerSessionId: randomUUID() };
    const reserved = await ledger.reserve({ policy, scope, attemptId: randomUUID() });
    expect(reserved).toMatchObject({ ok: true, reservation: { slot: 20 } });
    if (!reserved.ok) throw new Error("expected slot 20");
    expect(await ledger.settle({ reservation: reserved.reservation, observation: { attemptId: reserved.reservation.attemptId, state: "rejected", inputTokens: 0, outputTokens: 0, reason: "deadline_before_dispatch" } })).toEqual({ ok: true });
    expect(await ledger.reserve({ policy, scope, attemptId: randomUUID() })).toEqual({ ok: false, code: "ai_budget_reached" });
    const aged = await runtime.query(
      "UPDATE rate_limit_buckets SET window_started_at=now()-interval '2 days' WHERE bucket_key=$1 RETURNING request_count, expires_at > now()+interval '1 year' AS retained", [key],
    );
    expect(aged.rows).toEqual([{ request_count: 20, retained: true }]);
  });

  async function example(atShop = false) {
    const workspaceId = (await runtime.query("INSERT INTO workspaces(slug,market,timezone) VALUES($1,'hk','Asia/Hong_Kong') RETURNING id", [randomUUID()])).rows[0].id as string;
    await runtime.query("INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,'campaign@example.test','owner',now())", [workspaceId, actorId]);
    const locationId = atShop ? (await runtime.query(
      "INSERT INTO locations(workspace_id,slug,name) VALUES($1,'central','Central') RETURNING id", [workspaceId],
    )).rows[0].id as string : null;
    const chat = await studioRepository(runtime).createConversation({ workspaceId, actorId, locationId });
    const offerId = (await runtime.query(
      "INSERT INTO offers(workspace_id,location_id,title,details,valid_from,valid_until) VALUES($1,$2,'Lunch','Soup',CURRENT_DATE - 1,CURRENT_DATE + 2) RETURNING id", [workspaceId, locationId],
    )).rows[0].id as string;
    await runtime.query("SELECT public.confirm_offer($1,$2,1)", [offerId, actorId]);
    const actionId = (await runtime.query(
      `INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,offer_id,location_id)
       VALUES($1,'offer-instagram-post','{}','{}',$4,'low',0,'[]',5,'Beta',$2,$3,$5) RETURNING id`,
      [workspaceId, `offer:${offerId}:offer-instagram-post`, offerId, JSON.stringify({ offer_revision: 1 }), locationId],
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

  async function scenario(atShop = false) {
    const target = await example(atShop);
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

  async function review(atShop = false) {
    const target = await scenario(atShop);
    const { workspaceId, actionId, campaign, chat, submit } = target;
    const { versionId } = await submit();
    if (!versionId) throw new Error("no campaign version");
    const editor = randomUUID();
    const email = editor + "@example.test";
    await runtime.query("INSERT INTO app_users(id,email) VALUES($1,$2)", [editor, email]);
    await runtime.query(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at,location_scope) VALUES($1,$2,$3,'manager',now(),$4)",
      [workspaceId, editor, email, chat.location_id ? [chat.location_id] : null],
    );
    const studio = studioRepository(runtime, work => withTransaction(work, runtime));
    const share = { workspaceId, actorId, conversationId: chat.id, userId: editor };
    await studio.addConversationMember({ ...share, role: "editor" });
    const scope = { workspaceId, conversationId: chat.id, locationId: chat.location_id };
    const load = async (reader = actorId) => (await readCampaignStates(scope, reader, [campaign.requestId], runtime))[0];
    const repo = artifactRepository(runtime);
    const reminders = copyFollowUpRepository(runtime);
    const pending = { workspaceId, actionId, versionId, actorId, locale: "en", decision: "pending" as const };
    const applications = applicationRepository(runtime);
    const report = (user = actorId, version: string | null = versionId) => applications.assertApplied({
      workspace_id: workspaceId, action_id: actionId, output_version_id: version, asserted_by: user,
      source: "owner_asserted", note: null, evidence: null,
    }, new Date().toISOString());
    const retract = (user = actorId) => applications.retract(workspaceId, actionId, user, new Date().toISOString());
    return { ...target, editor, versionId, studio, share, load, repo, reminders, pending, report, retract };
  }

  it.each(["removed", "read-only", "archived", "restricted", "viewer"] as const)(
    "refuses campaign review and first delivery after the editor becomes %s", async change => {
      const { repo, workspaceId, editor, share, studio, actionId, versionId } = await review();
      const scope = { ...(await repo.versionScope(versionId))!, actorId: editor };
      expect(await checkCampaignApproval(scope, runtime)).toBeNull();
      if (change === "removed") await studio.removeConversationMember(share);
      if (change === "read-only") await studio.addConversationMember({ ...share, role: "viewer" });
      if (change === "archived") await runtime.query("UPDATE studio_conversations SET status='archived' WHERE id=$1", [share.conversationId]);
      if (change === "restricted") await runtime.query("UPDATE workspace_members SET location_scope=$3 WHERE workspace_id=$1 AND user_id=$2", [workspaceId, editor, [randomUUID()]]);
      if (change === "viewer") await runtime.query("UPDATE workspace_members SET role='viewer' WHERE workspace_id=$1 AND user_id=$2", [workspaceId, editor]);
      expect(await checkCampaignApproval(scope, runtime)).toBe("version_not_found");
      await expect(repo.approveOutputVersion(versionId, editor, null)).rejects.toThrow("version_not_found");
      await expect(repo.decideOutputVersion(versionId, editor, "rejected", null)).rejects.toThrow("version_not_found");
      await expect(createVersion(repo, { actionId, actorId: editor, authorType: "user", body: "Edit", baseVersionId: versionId }))
        .rejects.toMatchObject({ code: "version_not_found" });
      if (change === "archived") {
        await expect(repo.approveOutputVersion(versionId, actorId, null)).rejects.toThrow("version_not_found");
        return;
      }
      await repo.approveOutputVersion(versionId, actorId, null);
      await expect(repo.exportOutputVersion(versionId, editor, "copy", randomUUID())).rejects.toThrow("version_not_found");
      expect((await runtime.query("SELECT id FROM deliveries WHERE version_id=$1", [versionId])).rows).toEqual([]);
    },
  );

  it("keeps scoped editor saves, review and delivery available with the campaign switch off", async () => {
    const { repo, editor, actionId, versionId, studio, share } = await review(true);
    vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "false");
    try {
      const { body } = (await repo.assistantVersion(versionId, actionId, share.workspaceId))!;
      const edit = await createVersion(repo, { actionId, actorId: editor, authorType: "user", baseVersionId: versionId, body });
      const scope = { ...(await repo.versionScope(edit.versionId))!, actorId: editor };
      expect(await checkCampaignApproval(scope, runtime)).toBeNull();
      await repo.approveOutputVersion(edit.versionId, editor, null);
      const key = randomUUID();
      expect(await repo.exportOutputVersion(edit.versionId, editor, "export", key)).toMatchObject({ counted: true });
      await studio.removeConversationMember(share);
      await expect(repo.exportOutputVersion(edit.versionId, editor, "export", key)).rejects.toThrow("version_not_found");
      expect(await checkCampaignApproval(scope, runtime)).toBe("version_not_found");
    } finally { vi.unstubAllEnvs(); }
  });

  it.each(["removed", "restricted"])("blocks %s managers from workspace campaign reminders, reports and retraction", async change => {
    const { repo, workspaceId, editor, share, studio, versionId, pending, reminders, report, retract } = await review();
    await repo.approveOutputVersion(versionId, actorId, null);
    await repo.exportOutputVersion(versionId, actorId, "copy", randomUUID());
    if (change === "removed") await studio.removeConversationMember(share);
    else await runtime.query("UPDATE workspace_members SET location_scope=$3 WHERE workspace_id=$1 AND user_id=$2", [workspaceId, editor, [randomUUID()]]);
    const refused = { ok: false, error: "version_not_applicable" };
    expect(await reminders.record({ ...pending, actorId: editor })).toEqual(refused);
    const saved = await reminders.record(pending);
    if (!saved.ok) throw new Error("pending reminder missing");
    expect(await reminders.record({ ...pending, actorId: editor, decision: "not_yet", expectedRecordId: saved.id })).toEqual(refused);
    expect(await report(editor)).toEqual({ ok: false, reason: "version_not_applicable" });
    expect(await report(editor, null)).toEqual({ ok: false, reason: "version_not_applicable" });
    expect(await report()).toMatchObject({ ok: true });
    expect(await retract(editor)).toEqual({ retracted: 0 });
    expect(await retract()).toEqual({ retracted: 1 });
  });

  it("shows a campaign reminder on Today only while the member can answer in its chat", async () => {
    const { repo, workspaceId, versionId, pending, reminders, studio, share, editor } = await review();
    await repo.approveOutputVersion(versionId, actorId, null);
    await repo.exportOutputVersion(versionId, actorId, "copy", randomUUID());
    expect(await reminders.record(pending)).toMatchObject({ ok: true });
    const today = (userId: string) => workspaceReadRepository(runtime).homeCopyFollowUp(workspaceId, null, null, userId);
    expect(await today(editor)).toMatchObject({ versionId });
    await studio.removeConversationMember(share);
    expect(await today(editor)).toBeNull();
    expect(await today(actorId)).toMatchObject({ versionId });
  });

  it("keeps an ordinary task on the same workspace independent of campaign access", async () => {
    const { repo, workspaceId, editor, share, studio } = await review();
    await studio.removeConversationMember(share);
    await runtime.query("UPDATE workspace_members SET location_scope=$3 WHERE workspace_id=$1 AND user_id=$2", [workspaceId, editor, [randomUUID()]]);
    const actionId = (await runtime.query(
      `INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key)
       VALUES($1,'ig-bio','{}','{}','{}','low',0,'[]',5,'Live',$2) RETURNING id`, [workspaceId, randomUUID()],
    )).rows[0].id;
    const { versionId } = await createVersion(repo, { actionId, actorId: editor, authorType: "user", body: "Ordinary task" });
    await repo.approveOutputVersion(versionId, editor, null);
    await repo.exportOutputVersion(versionId, editor, "export", randomUUID());
    try {
      enableCampaign(workspaceId);
      expect(await copyFollowUpRepository(runtime).record({
        workspaceId, actionId, versionId, actorId: editor, locale: "en", decision: "pending", mode: "export",
      })).toEqual({ ok: false, error: "version_not_applicable" });
      expect(await workspaceReadRepository(runtime).homeCopyFollowUp(workspaceId, null, null, actorId)).toBeNull();
    } finally { vi.unstubAllEnvs(); }
    await repo.exportOutputVersion(versionId, editor, "copy", randomUUID());
    const record = () => copyFollowUpRepository(runtime).record({ workspaceId, actionId, versionId, actorId: editor, locale: "en", decision: "pending" });
    const saved = await record();
    expect(saved.ok).toBe(true);
    const applications = applicationRepository(runtime);
    const apply = (version: string | null) => applications.assertApplied({
      workspace_id: workspaceId, action_id: actionId, output_version_id: version, asserted_by: editor,
      source: "owner_asserted", note: null, evidence: null,
    }, new Date().toISOString());
    expect(await apply(null)).toMatchObject({ ok: true });
    expect(await apply(versionId)).toMatchObject({ ok: true });
    expect(await record()).toEqual(saved);
    expect(await applications.retract(workspaceId, actionId, editor, new Date().toISOString())).toEqual({ retracted: 2 });
  });

  it.each(["replaced", "reconfirmed", "expired"] as const)(
    "revalidates a previous export key when the approved offer or version is %s", async change => {
      const { workspaceId, repo, versionId, actionId, offerId } = await review(true);
      await repo.approveOutputVersion(versionId, actorId, null);
      const key = randomUUID();
      const mode = change === "replaced" ? "copy" : "export";
      const deliver = () => repo.exportOutputVersion(versionId, actorId, mode, key);
      const receipt = await deliver();
      expect(receipt).toMatchObject({ counted: true, version_id: versionId });
      expect(await deliver()).toMatchObject({ counted: false, delivery_id: receipt.delivery_id, version_id: versionId });

      if (change === "replaced") {
        const v2 = await createVersion(repo, { actionId, actorId, authorType: "user", baseVersionId: versionId, body: "New lunch copy" });
        await repo.approveOutputVersion(v2.versionId, actorId, null);
      } else if (change === "reconfirmed") {
        await runtime.query("UPDATE offers SET revision=2,status='draft',confirmed_at=NULL,confirmed_by=NULL,details='Salad' WHERE id=$1", [offerId]);
        await runtime.query("SELECT public.confirm_offer($1,$2,2)", [offerId, actorId]);
      } else {
        await runtime.query("UPDATE offers SET valid_from=CURRENT_DATE-10,valid_until=CURRENT_DATE-5 WHERE id=$1", [offerId]);
      }
      await expect(deliver()).rejects.toThrow(change === "replaced" ? /not_approved|version_closed|version_conflict/
        : change === "expired" ? "offer_expired" : "offer_changed");
      expect((await runtime.query("SELECT id,counted FROM deliveries WHERE workspace_id=$1", [workspaceId])).rows)
        .toEqual([{ id: receipt.delivery_id, counted: true }]);
      expect((await runtime.query("SELECT approved_deliveries FROM workspace_usage WHERE workspace_id=$1", [workspaceId])).rows)
        .toEqual([{ approved_deliveries: 1 }]);
    },
  );

  it("withdraws a report even when a newer promotion has taken the same open slot", async () => {
    const { workspaceId, offerId, actionId, versionId, repo, report, retract, load } = await review();
    await repo.approveOutputVersion(versionId, actorId, null);
    await repo.exportOutputVersion(versionId, actorId, "copy", randomUUID());
    expect(await report()).toMatchObject({ ok: true });
    const closed = (await runtime.query("SELECT * FROM actions WHERE id=$1", [actionId])).rows[0];
    expect(closed.action_state).toBe("completed");
    const scope = (await offerRepository(runtime).scope(offerId))!;
    const next = await withLockedOffer(scope, {
      workspaceId, userId: actorId, workspaceSlug: "test", email: "campaign@example.test", role: "owner", locationScope: null,
    }, "promote", locked => actionMutationRepository(locked.client).createObjective(
      { ...closed, source: "owner_objective", action_state: "ready" }, locked,
    ), runtime);
    expect(next.created).toBe(true);
    expect(next.id).not.toBe(actionId);
    expect(await retract()).toEqual({ retracted: 1 });
    expect(await retract()).toEqual({ retracted: 0 });
    expect(await load()).toMatchObject({ posting: { versionId, status: "unknown" } });
    expect((await runtime.query(
      "SELECT id,action_state FROM actions WHERE workspace_id=$1 AND dedupe_key=$2 ORDER BY action_state",
      [workspaceId, closed.dedupe_key],
    )).rows).toEqual([{ id: actionId, action_state: "completed" }, { id: next.id, action_state: "ready" }]);
    expect((await runtime.query("SELECT count(*)::int AS live FROM action_applications WHERE action_id=$1 AND retracted_at IS NULL", [actionId])).rows)
      .toEqual([{ live: 0 }]);
  });

  it("shows a report on the approved version even if recording the reminder failed", async () => {
    const { repo, versionId, load, report, retract, studio, share, editor } = await review(true);
    await repo.approveOutputVersion(versionId, actorId, null);
    expect(await load()).not.toHaveProperty("manualPosting");
    await repo.exportOutputVersion(versionId, actorId, "copy", randomUUID());
    // A server receipt alone cannot prove clipboard access. No automatic question.
    const receipt = await load();
    expect(receipt).not.toHaveProperty("posting");
    expect(receipt).toMatchObject({ manualPosting: { versionId, versionNo: 1, locationName: "Central" } });
    await studio.addConversationMember({ ...share, role: "viewer" });
    expect(await load(editor)).not.toHaveProperty("manualPosting");
    expect(await report()).toMatchObject({ ok: true });
    const reported = await load();
    expect(reported).not.toHaveProperty("manualPosting");
    expect(reported).toMatchObject({ posting: { status: "posted", versionId, mode: "copy", id: expect.any(String), reportedByMe: true } });
    await retract();
    expect(await load()).toMatchObject({ posting: { status: "unknown", versionId } });
  });

  it("keeps a delivered member edit's reminder and reports separate from a newer draft", async () => {
    const { repo, actionId, workspaceId, versionId, load, reminders, pending, report, retract, editor } = await review(true);
    const edit = (baseVersionId: string) => createVersion(repo, { actionId, actorId, authorType: "user", body: "Lunch", baseVersionId });
    const approved = await edit(versionId);
    await repo.approveOutputVersion(approved.versionId, actorId, null);
    await repo.exportOutputVersion(approved.versionId, actorId, "copy", randomUUID());
    const saved = await reminders.record({ ...pending, versionId: approved.versionId });
    if (!saved.ok) throw new Error("pending reminder missing");
    const latestEdit = await edit(approved.versionId);
    const posting = { id: saved.id, versionId: approved.versionId, versionNo: 2, mode: "copy", locationName: "Central" };
    expect(await workspaceReadRepository(runtime).homeCopyFollowUp(workspaceId, null, null, actorId)).toMatchObject(posting);
    expect(await load()).toMatchObject({ latestEdit, posting: { ...posting, status: "pending" } });
    expect(await report(editor, approved.versionId)).toMatchObject({ ok: true });
    const other = await load();
    expect(other).toMatchObject({ latestEdit, posting: { ...posting, status: "posted", reportedByMe: false } });
    expect(JSON.stringify(other)).not.toContain(editor);
    expect(await load(editor)).toMatchObject({ posting: { ...posting, status: "posted", reportedByMe: true } });
    await retract();
    expect(await load()).toMatchObject({ latestEdit, posting: { ...posting, status: "unknown", canReport: true } });
  });

  it("a newer pending reminder coexists with an earlier live report on the same campaign", async () => {
    const { actionId, repo, versionId, load, reminders, pending, report, retract, editor } = await review(true);
    const edit = (baseVersionId: string, body: string) =>
      createVersion(repo, { actionId, actorId, authorType: "user", body, baseVersionId });
    const v2 = await edit(versionId, "Weekday lunch for friends");
    await repo.approveOutputVersion(v2.versionId, actorId, null);
    await repo.exportOutputVersion(v2.versionId, actorId, "copy", randomUUID());
    expect(await reminders.record({ ...pending, versionId: v2.versionId, mode: "copy" })).toMatchObject({ ok: true });
    const v3 = await edit(v2.versionId, "Weekday lunch for colleagues");
    expect(await report(actorId, v2.versionId)).toMatchObject({ ok: true });
    await repo.approveOutputVersion(v3.versionId, actorId, null);
    await repo.exportOutputVersion(v3.versionId, actorId, "export", randomUUID());
    try {
      enableCampaign(pending.workspaceId);
      expect(await reminders.record({ ...pending, versionId: v3.versionId, mode: "export" })).toMatchObject({ ok: true });
    } finally { vi.unstubAllEnvs(); }

    const posting = { status: "pending", versionId: v3.versionId, versionNo: 3, mode: "export" };
    const earlier = { status: "posted", versionId: v2.versionId, versionNo: 2, mode: "copy" };
    expect(await load()).toMatchObject({ posting, earlierReports: [{ ...earlier, reportedByMe: true }] });
    expect(await load(editor)).toMatchObject({ posting, earlierReports: [{ ...earlier, reportedByMe: false }] });
    expect(await retract()).toEqual({ retracted: 1 });
    const after = await load();
    expect(after).toMatchObject({ posting });
    if (after.status !== "ready") throw new Error("missing campaign history");
    expect(after.earlierReports ?? []).toHaveLength(0);
  });

  it("keeps a live V2 report and correction alongside a V3 receipt without a reminder on the same run", async () => {
    const { repo, actionId, versionId, load, reminders, pending, report, retract } = await review(true);
    const edit = (baseVersionId: string, body: string) =>
      createVersion(repo, { actionId, actorId, authorType: "user", body, baseVersionId });
    const v2 = await edit(versionId, "Lunch for two");
    await repo.approveOutputVersion(v2.versionId, actorId, null);
    await repo.exportOutputVersion(v2.versionId, actorId, "copy", randomUUID());
    expect(await reminders.record({ ...pending, versionId: v2.versionId, mode: "copy" })).toMatchObject({ ok: true });
    const v3 = await edit(v2.versionId, "Lunch for friends");
    expect(await report(actorId, v2.versionId)).toMatchObject({ ok: true });
    await repo.approveOutputVersion(v3.versionId, actorId, null);
    // Clipboard denial after the server receipt leaves V3 without a reminder.
    await repo.exportOutputVersion(v3.versionId, actorId, "copy", randomUUID());
    const manualPosting = { versionId: v3.versionId, versionNo: 3, locationName: "Central" };
    const history = { versionId: v2.versionId, versionNo: 2, canReport: false };
    expect(await load()).toMatchObject({ manualPosting, posting: { ...history, status: "posted", reportedByMe: true } });
    expect(await retract()).toEqual({ retracted: 1 });
    expect(await load()).toMatchObject({ manualPosting, posting: { ...history, status: "unknown" } });
  });

  it("derives task campaign access from each version's origin, pilot and current chat permissions", async () => {
    const { repo, actionId, workspaceId, versionId, editor, studio, share } = await review(true);
    const edit = await createVersion(repo, { actionId, actorId, authorType: "user", body: "Lunch", baseVersionId: versionId });
    const versions = () => workspaceReadRepository(runtime).versions(workspaceId, [actionId], editor);
    try {
      enableCampaign(workspaceId);
      expect(await versions()).toMatchObject([{ id: edit.versionId, campaign: "pilot" }, { id: versionId, campaign: "pilot" }]);
      vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "false");
      expect(await versions()).toMatchObject([{ campaign: "inactive" }, { campaign: "inactive" }]);
      vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "true");
      await studio.removeConversationMember(share);
      expect(await versions()).toMatchObject([{ campaign: "restricted" }, { campaign: "restricted" }]);
    } finally { vi.unstubAllEnvs(); }
  });

  it("recovers a manual report and its correction without a reminder, on its own run only", async () => {
    const { repo, workspaceId, versionId, load, report, retract, submit, chat } = await review();
    await repo.approveOutputVersion(versionId, actorId, null);
    await repo.exportOutputVersion(versionId, actorId, "export", randomUUID());
    const requestId = randomUUID();
    await submit({ requestId, baseVersionId: versionId, refinement: "Shorter" });
    expect(await load()).not.toHaveProperty("posting");
    expect(await report()).toMatchObject({ ok: true });
    expect(await load()).toMatchObject({ newerWork: true, posting: { status: "posted", versionId, mode: "export" } });
    const [next] = await readCampaignStates({ workspaceId, conversationId: chat.id, locationId: null }, actorId, [requestId], runtime);
    expect(next).toMatchObject({ status: "ready" });
    expect(next).not.toHaveProperty("posting");
    await retract();
    expect(await load()).toMatchObject({ posting: { status: "unknown", versionId, mode: "export" } });
  });

  it("withdraws all reports together only with access to every affected chat", async () => {
    const { repo, workspaceId, versionId, editor, studio, submit, load, report, retract } = await review();
    await repo.approveOutputVersion(versionId, actorId, null);
    await repo.exportOutputVersion(versionId, actorId, "copy", randomUUID());
    const other = await studio.createConversation({ workspaceId, actorId });
    const requestId = randomUUID();
    const next = await submit({ conversationId: other.id, requestId, baseVersionId: versionId });
    if (!next.versionId) throw new Error("no second campaign version");
    expect(await report(editor)).toMatchObject({ ok: true });
    await repo.approveOutputVersion(next.versionId, actorId, null);
    await repo.exportOutputVersion(next.versionId, actorId, "export", randomUUID());
    expect(await report(actorId, next.versionId)).toMatchObject({ ok: true });
    const second = async () => (await readCampaignStates(
      { workspaceId, conversationId: other.id, locationId: null }, actorId, [requestId], runtime,
    ))[0];
    expect(await retract(editor)).toEqual({ retracted: 0 });
    expect(await load()).toMatchObject({ posting: { status: "posted", versionId } });
    expect(await second()).toMatchObject({ posting: { status: "posted", versionId: next.versionId } });
    expect(await retract()).toEqual({ retracted: 2 });
    expect(await load()).toMatchObject({ posting: { status: "unknown", versionId, canReport: false } });
    expect(await second()).toMatchObject({ posting: { status: "unknown", versionId: next.versionId, canReport: true } });
  });

  it.each(["later", "not_yet"] as const)("conflicts on stale %s after a teammate's report and correction", async decision => {
    const { repo, editor, versionId, actionId, pending, reminders, report, retract } = await review();
    await repo.approveOutputVersion(versionId, actorId, null);
    await repo.exportOutputVersion(versionId, actorId, "copy", randomUUID());
    const saved = await reminders.record(pending);
    if (!saved.ok) throw new Error("pending reminder missing");
    const answer = { ...pending, decision, expectedRecordId: saved.id };
    expect(await report(editor)).toMatchObject({ ok: true });
    const changed = { ok: false, error: "follow_up_changed" };
    expect(await reminders.record(answer)).toEqual(changed);
    expect(await retract(editor)).toEqual({ retracted: 1 });
    expect(await reminders.record(answer)).toEqual(changed);
    expect((await runtime.query("SELECT id FROM audit_events WHERE entity_id=$1 AND event='action.copy_follow_up_recorded'", [actionId])).rows).toHaveLength(1);
  });

  it("reuses a copy reminder after a download, including a teammate's dismissal and manual report", async () => {
    const { workspaceId, editor, repo, versionId, reminders, pending, load, report } = await review(true);
    const today = () => workspaceReadRepository(runtime).homeCopyFollowUp(workspaceId, null, null, actorId);
    try {
      enableCampaign(workspaceId);
      await repo.approveOutputVersion(versionId, actorId, null);
      await repo.exportOutputVersion(versionId, actorId, "copy", randomUUID());
      const saved = await reminders.record({ ...pending, mode: "copy" });
      if (!saved.ok) throw new Error("pending reminder missing");
      await repo.exportOutputVersion(versionId, editor, "export", randomUUID());
      const download = { ...pending, mode: "export" as const, actorId: editor };
      expect(await reminders.record(download)).toEqual(saved);
      expect(await today()).toMatchObject({ id: saved.id, mode: "copy", locationName: "Central", campaignChannel: "instagram" });
      const dismissed = await reminders.record({ ...pending, actorId: editor, decision: "not_yet", expectedRecordId: saved.id });
      expect(dismissed.ok).toBe(true);
      expect(await reminders.record(download)).toEqual(dismissed);
      expect(await today()).toBeNull();
      expect(await load()).toMatchObject({ posting: { status: "not_yet", mode: "copy", canReport: true } });
      expect(await report()).toMatchObject({ ok: true });
      expect(await load(editor)).toMatchObject({ posting: { status: "posted", reportedByMe: false } });
    } finally { vi.unstubAllEnvs(); }
  });

  function enableCampaign(workspaceId: string) {
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
    vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
    vi.stubEnv("OFFER_PROMOTIONS_ENABLED", "true");
    vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "true");
    vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", workspaceId);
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
    const today = () => workspaceReadRepository(runtime).homeCopyFollowUp(workspaceId, null, null, actorId);
    const input = { workspaceId, actorId, actionId, versionId, locale: "en", decision: "pending" as const, mode: "export" as const };
    const reject = { ok: false, error: "version_not_applicable" };
    const ready = await repository.versionScope(versionId);
    expect(ready?.campaign).toBe(true);
    expect(await checkCampaignApproval({ ...ready!, actorId }, runtime)).toBeNull();
    await repository.approveOutputVersion(versionId, actorId, null);
    try {
      enableCampaign(workspaceId);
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
      const clock = (minutes: number) => ({
        query: (sql: string, args: unknown[]) => runtime.query(sql.replaceAll("now()", "(now() + interval '" + minutes + " minutes')"), args)
      } as Pick<Pool, "query">);
      const homeAt = (minutes: number) => workspaceReadRepository(clock(minutes)).homeCopyFollowUp(workspaceId, null, null, actorId);
      const studioAt = async (minutes: number) => (await readCampaignStates(
        { workspaceId, conversationId: chat.id, locationId: null }, actorId, [campaign.requestId], clock(minutes),
      ))[0];
      expect(await homeAt(1439)).toBeNull();
      expect(await studioAt(1439)).toMatchObject({ posting: { status: "later", id: later.id } });
      expect(await homeAt(1440)).toMatchObject({ id: later.id, versionId, mode: "export" });
      expect(await studioAt(1440)).toMatchObject({ posting: { status: "pending", id: later.id, mode: "export" } });
      const applications = applicationRepository(runtime);
      const report = { workspace_id: workspaceId, action_id: actionId, output_version_id: versionId,
        source: "owner_asserted" as const, asserted_by: actorId, note: null, evidence: null };
      expect(await applications.assertApplied(report, new Date().toISOString())).toMatchObject({ ok: true });
      expect(await applications.assertApplied(report, new Date().toISOString())).toMatchObject({ ok: false, reason: "duplicate" });
      expect(await studio()).toMatchObject({ posting: { status: "posted", versionId } });
      expect(await homeAt(1440)).toBeNull();
      await applications.retract(workspaceId, actionId, actorId, new Date().toISOString());
      expect(await homeAt(1440)).toBeNull();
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
    expect(await checkCampaignApproval({ ...changed!, actorId }, runtime)).toBe("offer_conflict");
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

  it("a fresh conversation cannot use a draft from an archived campaign as model evidence", async () => {
    const { submit, workspaceId, chat, llm } = await scenario();
    const first = await submit();
    expect(first.versionId).toBeTruthy();
    await runtime.query("UPDATE studio_conversations SET status='archived' WHERE id=$1", [chat.id]);
    const other = await studioRepository(runtime).createConversation({ workspaceId, actorId });
    await expect(submit({
      requestId: randomUUID(), conversationId: other.id, baseVersionId: first.versionId, refinement: "Shorter",
    })).rejects.toMatchObject({ code: "forbidden" });
    expect(llm).toHaveBeenCalledTimes(1);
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
    const { actionId, submit, llm, workspaceId, chat, campaign } = await scenario();
    llm.mockImplementationOnce(async () => {
      await createVersion(artifactRepository(runtime), { actionId, actorId, authorType: "user", body: "Keep this" });
      return { text: JSON.stringify({ facts_needed: ["Unknown contact"] }), usage: { inputTokens: 8, outputTokens: 2 } };
    });
    const result = await submit();
    expect(result).toMatchObject({ state: "failed", error: "version_conflict" });
    const [recovered] = await readCampaignStates(
      { workspaceId, conversationId: chat.id, locationId: null }, actorId, [campaign.requestId], runtime,
    );
    expect(recovered).toMatchObject({ status: "changed", usagePending: false, runId: result.runId });
    expect(recovered).not.toHaveProperty("command");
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

  it("keeps an overlong campaign out of version history and restores its correction hint", async () => {
    const { workspaceId, chat, actionId, submit, llm } = await scenario();
    const first = await submit();
    const requestId = randomUUID();
    const result = await submit({ requestId, baseVersionId: first.versionId, refinement: "最多 20 字" });
    expect(result.state).toBe("failed");
    expect(llm).toHaveBeenCalledTimes(3);
    const [state] = await readCampaignStates({ workspaceId, locationId: null, conversationId: chat.id }, actorId, [requestId], runtime);
    expect(state).toMatchObject({ status: "failed", inputHint: "campaign_too_long", retryable: true });
    expect((await runtime.query("SELECT id FROM output_versions WHERE action_id=$1", [actionId])).rows).toEqual([{ id: first.versionId }]);
    const run = (await runtime.query("SELECT output,input_tokens,output_tokens FROM action_runs WHERE id=$1", [result.runId])).rows[0];
    expect(run).toMatchObject({ output: null, input_tokens: 30, output_tokens: 24 });
    const { rows } = await runtime.query(
      "SELECT payload FROM audit_events WHERE entity_id=$1 AND event='run.failed'", [result.runId],
    );
    expect(rows).toEqual([{ payload: {
      locale: "zh-HK", agent_key: "promotion_copy", action_id: actionId, reason: "campaign_too_long",
      length_correction: { limit: 20, original: 34, final: 34, corrected: false },
    } }]);
  });

  it("audits a dispatched length correction on success without storing campaign wording in the payload", async () => {
    const { actionId, submit, llm } = await scenario();
    const first = await submit();
    const original = await llm.mock.results[0].value;
    const body = JSON.parse(original.text).body;
    llm.mockResolvedValueOnce({ ...original, text: JSON.stringify({ title: "Lunch", body: `${body} 😋` }) });
    const result = await submit({
      requestId: randomUUID(), baseVersionId: first.versionId, refinement: "At most 34 characters",
    });
    expect(result).toMatchObject({ state: "succeeded", versionNo: 2 });
    expect(llm).toHaveBeenCalledTimes(3);
    const { rows } = await runtime.query(
      "SELECT payload FROM audit_events WHERE entity_id IN ($1,$2) AND event='run.succeeded' ORDER BY entity_id=$1 DESC",
      [first.runId, result.runId],
    );
    expect(rows).toEqual([
      { payload: {
        locale: "zh-HK", agent_key: "promotion_copy", action_id: actionId,
        version_id: first.versionId, version_no: 1,
      } },
      { payload: {
        locale: "zh-HK", agent_key: "promotion_copy", action_id: actionId, version_id: result.versionId, version_no: 2,
        length_correction: { limit: 34, original: 36, final: 34, corrected: true },
      } },
    ]);
  });

  it("recovers an empty completion from the audit reason before and after a successful retry", async () => {
    const { workspaceId, campaign, chat, request, submit } = await scenario();
    const runId = await runs.queue(request);
    await runs.start({ runId, actorId, locale: "zh-HK" });
    await runs.finish({ runId, actorId, locale: "zh-HK", offerRevision: campaign.expectedOfferRevision, output: null, error: "AI 草稿生成暫時未能使用",
      reason: "no_model_output", usage: { inputTokens: 1392, outputTokens: 6000 }, costUsd: 0.005078, finishedAt: new Date() });
    const read = async () => (await readCampaignStates({ workspaceId, locationId: null, conversationId: chat.id },
      actorId, [campaign.requestId], runtime))[0];
    expect(await read()).toMatchObject({ status: "failed", inputHint: "no_model_output", retryable: true });
    expect(await submit({ requestId: randomUUID() })).toMatchObject({ state: "succeeded", versionNo: 1 });
    expect(await read()).toMatchObject({ status: "changed", inputHint: "no_model_output", canStartBrief: false });
  });

  it("recovers a specific offer issue without saving rejected text", async () => {
    const { submit, llm, workspaceId, campaign, chat } = await scenario();
    llm.mockResolvedValueOnce({ text: JSON.stringify({ title: "Lunch", body: "Rejected wording HK$199" }), usage: { inputTokens: 8, outputTokens: 2 } });
    expect(await submit()).toMatchObject({ state: "failed", error: "offer_conflict" });
    const [state] = await readCampaignStates({ workspaceId, locationId: null, conversationId: chat.id }, actorId, [campaign.requestId], runtime);
    expect(state).toMatchObject({ status: "failed", inputHint: "offer_price_mismatch" });
    expect(state).not.toHaveProperty("retryable");
    const row = (await runtime.query("SELECT output FROM action_runs WHERE workspace_id=$1", [workspaceId])).rows[0];
    expect(row.output).toEqual({ offer_issue: "offer_price_mismatch" });
    expect((await runtime.query("SELECT id FROM output_versions WHERE workspace_id=$1", [workspaceId])).rows).toEqual([]);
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

  it("withdraws an ordinary offer report while the next approval holds its action key", async () => {
    const { workspaceId, actionId } = await example();
    const repo = artifactRepository(runtime);
    const { version_id: versionId } = await repo.createOutputVersion({
      actionId, actor: actorId, authorType: "user", actionRunId: null, body: "Lunch",
      alt: null, meta: {}, baseVersionId: null, offerRevision: 1,
    });
    expect((await repo.versionScope(versionId))?.campaign).toBeUndefined();
    await repo.approveOutputVersion(versionId, actorId, null);
    await repo.exportOutputVersion(versionId, actorId, "copy", randomUUID());
    const next = await createVersion(repo, { actionId, actorId, authorType: "user", body: "New lunch", baseVersionId: versionId });
    const applications = applicationRepository(runtime);
    expect(await applications.assertApplied({
      workspace_id: workspaceId, action_id: actionId, output_version_id: versionId, asserted_by: actorId,
      source: "owner_asserted", note: null, evidence: null,
    }, new Date().toISOString())).toMatchObject({ ok: true });

    const { result, correction } = await withTransaction(async client => {
      // Pause an ordinary approval at the same KEY SHARE taken by approve_output_version.
      await client.query("SELECT id FROM actions WHERE id=$1 FOR KEY SHARE", [actionId]);
      let done = false;
      const correction = Promise.allSettled([applications.retract(workspaceId, actionId, actorId, new Date().toISOString())])
        .finally(() => { done = true; });
      await vi.waitFor(async () => {
        const blocked = await client.query(
          "SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)) LIMIT 1",
        );
        expect(done || blocked.rows.length > 0).toBe(true);
      }, { timeout: 5000, interval: 20 });
      const result = await artifactRepository(client).approveOutputVersion(next.versionId, actorId, null);
      return { result, correction };
    }, runtime);
    expect(result).toMatchObject({ kind: "approved", version_id: next.versionId });
    expect(await correction).toEqual([{ status: "fulfilled", value: { retracted: 1 } }]);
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
