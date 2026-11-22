import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importEnrollments, parseCsv, parseEnrollmentRows } from "../../scripts/report/pilot-enroll";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";
import { collectPilotReport } from "../../scripts/report/pilot-queries";
import { formatPilotText } from "../../scripts/report/pilot-format";
import { writePilotPack } from "../../scripts/report/pack";
import { parseIsoWeek } from "../../scripts/report/week";

// All enrolments are 2026-01-01. The 30-day window closes at 2026-01-31T00:00Z;
// the gate is read at 2026-03-01 so every January owner is matured. These are
// past instants, so now()-based writes from other tests cannot drift in.
const ENROLLED = "2026-01-01T00:00:00Z";
const AS_OF = "2026-03-01T00:00:00Z";
const WEEK = parseIsoWeek("2026-W09");

describe.runIf(process.env.NEON_INTEGRATION === "1")("owner pilot cohort report", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;

  const one = async <T = Record<string, unknown>>(sql: string, values: unknown[] = []) =>
    (await runtime.query(sql, values)).rows[0] as T;
  const workspace = async (demo = false) =>
    (await one<{ id: string }>("INSERT INTO workspaces(slug,market,is_demo,is_internal) VALUES($1,'hk',$2,false) RETURNING id", [`pilot-${randomUUID()}`, demo])).id;
  const user = async (code: string) =>
    (await one<{ id: string }>("INSERT INTO app_users(email,created_at) VALUES($1,$2) RETURNING id", [`pilot-${code}-${randomUUID()}@example.test`, ENROLLED])).id;
  const member = async (ws: string, userId: string, role: "owner" | "manager" | "viewer", acceptedAt = ENROLLED) =>
    (await one<{ id: string }>(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,$4,$5) RETURNING id",
      [ws, userId, `pilot-${randomUUID()}@example.test`, role, acceptedAt],
    )).id;
  const setRole = async (memberId: string, role: "owner" | "manager" | "viewer") =>
    runtime.query("UPDATE workspace_members SET role=$2 WHERE id=$1", [memberId, role]);
  const enroll = async (code: string, userId: string, overrides: Partial<{
    market: "hk" | "tw";
    status: "active" | "withdrawn";
    onboarding: "none" | "operator" | "unknown";
    claim: "oauth_verified" | "staff_assigned" | "contact_preference" | "email_consent" | "unknown";
    enrolledAt: string;
  }> = {}) => {
    await runtime.query(`
      INSERT INTO owner_pilot_enrollments (
        cohort, owner_code, owner_user_id, market, enrolled_at, status,
        acquisition_source, onboarding_help, ownership_claim, contact_channel, experiment_order
      ) VALUES ('pilot-bounds',$1,$2,$3,$4,$5,'direct',$6,$7,'whatsapp','ordinary_first')`, [
      `owner-${code}`, userId, overrides.market ?? "hk", overrides.enrolledAt ?? ENROLLED, overrides.status ?? "active",
      overrides.onboarding ?? "none", overrides.claim ?? "oauth_verified",
    ]);
    return (await one<{ id: string }>("SELECT id FROM owner_pilot_enrollments WHERE cohort='pilot-bounds' AND owner_code=$1", [`owner-${code}`])).id;
  };
  const action = async (ws: string) =>
    (await one<{ id: string }>(
      `INSERT INTO actions(workspace_id,location_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,action_state)
       VALUES($1,null,'review-response','{}','{}','{}','low',1,'[]',5,'Live',gen_random_uuid()::text,'in_progress') RETURNING id`, [ws],
    )).id;
  const delivery = async (ws: string, actionId: string, createdBy: string, at: string) => {
    const versionId = (await one<{ id: string }>(
      "INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type,approval_state,created_at) VALUES($1,$2,(SELECT coalesce(max(version_no),0)+1 FROM output_versions WHERE action_id=$2),'Fixture','user','approved',$3) RETURNING id",
      [ws, actionId, at],
    )).id;
    return (await one<{ id: string }>(
      "INSERT INTO deliveries(workspace_id,version_id,mode,state,counted,idempotency_key,created_by,created_at) VALUES($1,$2,'export','exported',true,gen_random_uuid()::text,$3,$4) RETURNING id",
      [ws, versionId, createdBy, at],
    )).id;
  };
  const exported = async (ws: string, createdBy: string, at: string) => delivery(ws, await action(ws), createdBy, at);

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");
    await applyMigrations(owner);
    const url = new URL(fixture.databaseUrl);
    url.username = "fixture_runtime";
    url.password = "fixture-only";
    runtime = new Pool({ connectionString: url.href });

    // A: first 2026-01-10, second exactly 7 days later -> success.
    {
      const ws = await workspace(); const u = await user("a");
      await member(ws, u, "owner"); await enroll("a", u);
      await exported(ws, u, "2026-01-10T00:00:00Z");
      const secondShop = await workspace();
      await member(secondShop, u, "owner");
      await exported(secondShop, u, "2026-01-17T00:00:00Z");
    }
    // B: second one second before 7 days -> not a gate success.
    {
      const ws = await workspace(); const u = await user("b");
      await member(ws, u, "owner"); await enroll("b", u);
      await exported(ws, u, "2026-01-10T00:00:00Z");
      await exported(ws, u, "2026-01-16T23:59:59Z");
      // Delivering another version of the first task also fails the repeat criterion.
      const first = (await one<{ action_id: string }>("SELECT action_id FROM output_versions WHERE workspace_id=$1 ORDER BY created_at LIMIT 1", [ws])).action_id;
      await delivery(ws, first, u, "2026-01-22T00:00:00Z");
    }
    // C: second at exactly 30 days -> outside the 30-day window.
    {
      const ws = await workspace(); const u = await user("c");
      await member(ws, u, "owner"); await enroll("c", u);
      await exported(ws, u, "2026-01-10T00:00:00Z");
      await exported(ws, u, "2026-01-31T00:00:00Z");
    }
    // D: manager on the first delivery, owner later. The manager delivery never
    // blocks the first known owner completion, which is 2026-01-20. A third
    // owner delivery on 2026-01-27 supplies the second qualifying delivery.
    {
      const ws = await workspace(); const u = await user("d");
      const membership = await member(ws, u, "manager");
      await enroll("d", u);
      await exported(ws, u, "2026-01-10T00:00:00Z");
      await setRole(membership, "owner");
      await exported(ws, u, "2026-01-20T00:00:00Z");
      await exported(ws, u, "2026-01-27T00:00:00Z");
    }
    // E: historical delivery inserted before enrolment -> no evidence row.
    {
      const ws = await workspace(); const u = await user("e");
      await member(ws, u, "owner");
      await exported(ws, u, "2026-01-05T00:00:00Z");
      await enroll("e", u);
    }
    // F: an evidence row that exists and says viewer -> not an owner completion.
    {
      const ws = await workspace(); const u = await user("f");
      await member(ws, u, "viewer"); await enroll("f", u);
      await exported(ws, u, "2026-01-10T00:00:00Z");
    }
    // G: demo workspace evidence is excluded from pilot measurement.
    {
      const ws = await workspace(true); const u = await user("g");
      await member(ws, u, "owner"); await enroll("g", u);
      await exported(ws, u, "2026-01-10T00:00:00Z");
    }
    // H: both deliveries are outside the 30-day window, so neither is a
    // qualifying completion even though one is before the as-of instant.
    {
      const ws = await workspace(); const u = await user("h");
      await member(ws, u, "owner"); await enroll("h", u);
      await exported(ws, u, "2026-02-20T00:00:00Z");
      await exported(ws, u, "2026-02-27T00:00:00Z");
    }
    // I: withdrawn owner stays in the fixed gate denominator.
    {
      const ws = await workspace(); const u = await user("i");
      await member(ws, u, "owner"); await enroll("i", u, { status: "withdrawn" });
    }
    // J/K: assisted and contact-claimed owners are excluded from the gate.
    {
      const ws = await workspace(); const u = await user("j");
      await member(ws, u, "owner"); await enroll("j", u, { onboarding: "operator" });
      await enroll("k", await user("k"), { claim: "contact_preference" });
    }
    // L: non-HK owner is outside the gate.
    {
      await enroll("l", await user("l"), { market: "tw" });
    }
    // M: enrolled after the as-of cut-off, so not matured at this as-of; its
    // post-as-of delivery must also be invisible to the bounded fact query.
    {
      const ws = await workspace(); const u = await user("m");
      await member(ws, u, "owner"); await enroll("m", u, { enrolledAt: "2026-02-15T00:00:00Z" });
      await exported(ws, u, "2026-03-02T00:00:00Z");
    }
  }, 90_000);

  afterAll(async () => {
    await Promise.all([runtime?.end(), owner?.end()]);
    fixture?.stop();
  });

  const report = async () => {
    const client = await runtime.connect();
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      return await collectPilotReport(client, { cohort: "pilot-bounds", asOf: new Date(AS_OF), week: WEEK });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  };

  it("only records a publish when the provider confirms delivery and the owner has scope", async () => {
    const ws = await workspace();
    const u = await user("publisher");
    await member(ws, u, "owner");
    const enrollment = await one<{ id: string }>(`INSERT INTO owner_pilot_enrollments
      (cohort,owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order)
      VALUES ('publish-test','publisher',$1,'hk',$2,'direct','none','staff_assigned','unknown','not_run') RETURNING id`, [u, ENROLLED]);
    const actionId = await action(ws);
    await runtime.query("INSERT INTO action_runs(workspace_id,action_id,agent_key,requested_by,created_at) VALUES ($1,$2,'review_reply_agent',$3,$4)", [ws, actionId, u, ENROLLED]);
    const version = await one<{ id: string }>(`INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type,approval_state)
      VALUES ($1,$2,1,'Thanks','user','approved') RETURNING id`, [ws, actionId]);
    const pending = await one<{ id: string }>(`INSERT INTO deliveries(workspace_id,version_id,mode,target_ref,state,counted,idempotency_key,created_by,created_at)
      VALUES ($1,$2,'publish','unique-review','publishing',false,gen_random_uuid()::text,$3,$4) RETURNING id`, [ws, version.id, u, ENROLLED]);
    const captured = () => runtime.query("SELECT event,action_id,actor_role_at_time,occurred_at FROM owner_pilot_actor_evidence WHERE enrollment_id=$1 ORDER BY occurred_at", [enrollment.id]);
    expect((await captured()).rows.map(row => row.event)).toEqual(["task_started"]);
    const confirmed = "2026-01-03T10:00:00.000Z";
    await runtime.query("UPDATE deliveries SET state='published',counted=true,verified_at=$2 WHERE id=$1", [pending.id, confirmed]);
    await runtime.query("UPDATE deliveries SET counted=true WHERE id=$1", [pending.id]);
    const events = (await captured()).rows;
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ event: "completion", action_id: actionId, actor_role_at_time: "owner", occurred_at: new Date(confirmed) });
    await expect(runtime.query("UPDATE owner_pilot_actor_evidence SET actor_role_at_time='manager' WHERE enrollment_id=$1", [enrollment.id])).rejects.toMatchObject({ code: "42501" });
  });

  it("validates a CSV without writing, applies once, keeps the baseline and permits withdrawal", async () => {
    const ws = await workspace();
    const u = await user("import");
    await member(ws, u, "owner");
    const csv = `owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order\nshop01,${u},hk,${ENROLLED},partner,none,staff_assigned,in_person,not_run`;
    const rows = parseEnrollmentRows(parseCsv(csv).rows, { cohort: "csv-verified" });
    const saved = () => runtime.query("SELECT enrolled_at,status,updated_at FROM owner_pilot_enrollments WHERE cohort='csv-verified'");
    await importEnrollments(runtime, rows, false);
    expect((await saved()).rowCount).toBe(0);
    expect(await importEnrollments(runtime, rows, true)).toMatchObject({ created: 1 });
    const baseline = (await saved()).rows[0];
    expect(await importEnrollments(runtime, rows, true)).toMatchObject({ unchanged: 1 });
    expect((await saved()).rows[0]).toEqual(baseline);
    await expect(importEnrollments(runtime, [{ ...rows[0]!, enrolledAt: '2026-01-02T00:00:00.000Z' }], true)).rejects.toThrow();
    await expect(importEnrollments(runtime, [{ ...rows[0]!, cohort: 'wrong-market', market: 'tw' }], true)).rejects.toThrow();
    await runtime.query("UPDATE workspaces SET is_internal=true WHERE id=$1", [ws]);
    expect(await importEnrollments(runtime, [{ ...rows[0]!, status: 'withdrawn' }], true)).toMatchObject({ updated: 1 });
    expect((await saved()).rows[0]).toMatchObject({ status: 'withdrawn', enrolled_at: baseline.enrolled_at });
  });

  it("uses exactly the 7-day and 30-day boundaries for two qualifying deliveries", async () => {
    const result = await report();
    const byCode = Object.fromEntries(result.owners.map(entry => [entry.ownerCode.slice("owner-".length), entry]));
    expect(byCode.a!.twoQualifyingDeliveries).toBe(true);
    expect(byCode.b!.twoQualifyingDeliveries).toBe(false);
    expect(byCode.c!.twoQualifyingDeliveries).toBe(false);
    expect(byCode.h!.twoQualifyingDeliveries).toBe(false);
    expect(result.gate.numerator).toBe(2);
    expect(result.gate.denominator).toBe(9);
  });

  it("selects a later owner completion after an earlier manager delivery", async () => {
    const result = await report();
    const d = result.owners.find(entry => entry.ownerCode === "owner-d")!;
    expect(d.firstCompletionAt).toBe("2026-01-20T00:00:00.000Z");
    expect(d.otherRoleCompletionCount).toBe(1);
    expect(d.twoQualifyingDeliveries).toBe(true);
  });

  it("separates unknown history and keeps the fixed denominator", async () => {
    const result = await report();
    const e = result.owners.find(entry => entry.ownerCode === "owner-e")!;
    expect(e.firstCompletionAt).toBeNull();
    expect(e.unknownQualifyingDeliveryCount).toBe(1);
    expect(result.gate.missingHistory).toBe(1);
    expect(result.gate.selected).toBe(result.gate.denominator);
    expect(result.enrollment.withdrawn).toBe(1);
    expect(result.rollup.withdrawnMatured).toBe(1);
  });

  it("excludes demo, viewer-role and post-as-of facts from successes", async () => {
    const result = await report();
    const f = result.owners.find(entry => entry.ownerCode === "owner-f")!;
    expect(f.firstCompletionAt).toBeNull();
    expect(f.otherRoleCompletionCount).toBe(1);
    const g = result.owners.find(entry => entry.ownerCode === "owner-g")!;
    expect(g.firstCompletionAt).toBeNull();
    expect(g.unknownQualifyingDeliveryCount).toBe(0);
    const h = result.owners.find(entry => entry.ownerCode === "owner-h")!;
    expect(h.firstCompletionAt).toBeNull();
    expect(h.twoQualifyingDeliveries).toBe(false);
    const m = result.owners.find(entry => entry.ownerCode === "owner-m")!;
    expect(m.firstCompletionAt).toBeNull();
    expect(m.unknownQualifyingDeliveryCount).toBe(0);
  });

  it("excludes assisted, contact-claimed, non-HK and young owners from the gate but rolls them up", async () => {
    const result = await report();
    expect(result.gate.exclusions.assistedOrUnknown).toBe(2);
    expect(result.gate.exclusions.notHk).toBe(1);
    expect(result.gate.exclusions.notMatured).toBe(1);
    expect(result.enrollment.notYetMatured).toBe(1);
    expect(result.rollup.enrolled).toBe(13);
  });

  /**
   * Phase 21: the arm split and the photo round trip are read from
   * owner_pilot_enrollments.email_arm, assets and action_runs. This case proves
   * the SQL itself, on its own cohort so the fixed gate assertions above stay
   * untouched.
   */
  it("reports the email arm and the photo round trip from their real tables", async () => {
    const ws = await workspace();
    // A workspace has exactly one owner, so the second owner gets their own shop.
    const plainWs = await workspace();
    const photoOwner = await user("photo");
    const plainOwner = await user("plain");
    await member(ws, photoOwner, "owner");
    await member(plainWs, plainOwner, "owner");
    for (const [code, userId, arm] of [["photo", photoOwner, "control"], ["plain", plainOwner, "weekly_email"]] as const) {
      await runtime.query(`
        INSERT INTO owner_pilot_enrollments (
          cohort, owner_code, owner_user_id, market, enrolled_at, acquisition_source, onboarding_help,
          ownership_claim, contact_channel, experiment_order, email_arm
        ) VALUES ('pilot-email',$1,$2,'hk',$3,'direct','none','oauth_verified','whatsapp','not_run',$4)`, [`owner-${code}`, userId, ENROLLED, arm]);
    }

    // The photo owner uploads an image, confirms its rights and runs a
    // photo-backed caption, then delivers that task.
    await runtime.query(
      `INSERT INTO assets(workspace_id,kind,storage_path,filename,rights_status,rights_confirmed_at,uploaded_by,created_at)
       VALUES($1,'image',$2,'lunch.jpg','approved',$3,$4,$5)`,
      [ws, `pilot/${randomUUID()}/lunch.jpg`, "2026-01-11T00:00:00Z", photoOwner, "2026-01-10T00:00:00Z"],
    );
    const captionAction = (await one<{ id: string }>(
      `INSERT INTO actions(workspace_id,location_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,action_state)
       VALUES($1,null,'social-post','{}','{}','{}','low',1,'[]',5,'Live',gen_random_uuid()::text,'in_progress') RETURNING id`, [ws],
    )).id;
    await runtime.query(
      `INSERT INTO action_runs(workspace_id,action_id,agent_key,input,requested_by,created_at)
       VALUES($1,$2,'social_post',$3::jsonb,$4,$5)`,
      [ws, captionAction, JSON.stringify({ asset_id: randomUUID() }), photoOwner, "2026-01-11T01:00:00Z"],
    );
    await delivery(ws, captionAction, photoOwner, "2026-01-12T00:00:00Z");

    // Phase 21 mail facts: both opted in, the control owner's row was sent and
    // the weekly-arm owner's row was held, so the block must report each arm.
    await runtime.query("UPDATE workspace_members SET mail_weekly_task=true WHERE user_id=ANY($1::uuid[])", [[photoOwner, plainOwner]]);
    await runtime.query(
      `INSERT INTO mail_outbox(workspace_id,user_id,kind,locale,state,payload,dedupe_key,expires_at,provider_message_id,sent_at)
       VALUES($1,$2,'weekly_task','en','sent','{}'::jsonb,'2026-W47',$3,'fixture-mail','2026-11-17T02:00:00Z')`,
      [ws, photoOwner, "2026-11-22T16:00:00Z"],
    );
    await runtime.query(
      `INSERT INTO mail_outbox(workspace_id,user_id,kind,locale,state,hold_reason,payload,dedupe_key,expires_at)
       VALUES($1,$2,'weekly_task','en','held','experiment_control','{}'::jsonb,'2026-W47',$3)`,
      [plainWs, plainOwner, "2026-11-22T16:00:00Z"],
    );

    const client = await runtime.connect();
    let text = "";
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      const result = await collectPilotReport(client, { cohort: "pilot-email", asOf: new Date(AS_OF), week: WEEK });
      expect(result.photoRoundTrip).toEqual({ uploaded: 1, rightsApproved: 1, captionWithPhoto: 1, captionThenDelivery: 1 });
      const arm = result.dimensions.find(dimension => dimension.key === "emailArm")!;
      expect(arm.values.find(value => value.key === "control")).toMatchObject({ enrolled: 1 });
      expect(arm.values.find(value => value.key === "weekly_email")).toMatchObject({ enrolled: 1 });
      expect(result.owners.find(owner => owner.ownerCode === "owner-photo")!.emailArm).toBe("control");
      expect(result.emailExperiment).toEqual([
        { arm: "control", owners: 1, optedIn: 1, sent: 1, held: 0 },
        { arm: "weekly_email", owners: 1, optedIn: 1, sent: 0, held: 1 },
      ]);
      text = formatPilotText(result);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }

    // The decision pack is written from a real report against the real schema,
    // so the artifact the meeting reads is proven, not only the console output.
    const directory = await mkdtemp(join(tmpdir(), "pilot-pack-it-"));
    try {
      const path = await writePilotPack(directory, {
        cohort: "pilot-email",
        week: WEEK,
        asOf: new Date(AS_OF),
        generatedAt: new Date(AS_OF),
        target: { host: "fixture-host", database: "fixture-database" },
      }, text);
      const body = await readFile(path, "utf8");
      expect(body).toContain("Pilot decision pack — pilot-email");
      expect(body).toContain("EMAIL EXPERIMENT");
      expect(body).toContain("control");
      expect(body).toContain("40 of the first 100 matured");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
