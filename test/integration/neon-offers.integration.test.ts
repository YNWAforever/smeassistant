import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import type { Membership } from "../../lib/auth";
import { withLockedOffer, type LockedOffer, type OfferScope } from "../../lib/workspace/offer-scope";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { applyMigrations, loadMigrations } from "../../scripts/neon/migrations";
import { actionMutationRepository } from "../../lib/repositories/action-mutations";
import { offerRepository } from "../../lib/repositories/offers";
import type { OfferInput } from "../../lib/workspace/offers";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

// P4.1 migration 0011 (docs/superpowers/specs/2026-10-01-offers-promotion-copy-design.md 1.1, 1.2, 1.4):
// the offers table, actions.offer_id, offer_is_expired, confirm_offer and archive_offer.
describe.runIf(process.env.NEON_INTEGRATION === "1")("Neon offers schema and functions", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query(
      "CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime",
    );
    const url = new URL(fixture.databaseUrl);
    url.username = "fixture_runtime";
    url.password = "fixture-only";
    runtime = new Pool({ connectionString: url.href, max: 5 });
  });

  beforeEach(async () => {
    // Nothing exists until the first test has applied the migrations.
    if ((await owner.query("SELECT to_regclass('public.offers') AS r")).rows[0].r) {
      await runtime.query("DELETE FROM workspaces; DELETE FROM app_users");
    }
  });

  afterAll(async () => {
    await Promise.all([runtime?.end(), owner?.end()]);
    fixture?.stop();
  });

  it("migration applies after 0010 and a second applyMigrations returns []", async () => {
    const migrations = await loadMigrations();
    const before = migrations.filter((m) => m.name < "0011_offers.sql");
    expect(before.at(-1)?.name).toBe("0010_mail_outbox.sql");
    expect(await applyMigrations(owner, before)).toHaveLength(10);
    // Later migrations are applied by their own tests; stop at 0011 here.
    const through0011 = migrations.filter((m) => m.name <= "0011_offers.sql");
    expect(await applyMigrations(owner, through0011)).toEqual(["0011_offers.sql"]);
    expect(await applyMigrations(owner, through0011)).toEqual([]);
  });

  async function workspace(market: "hk" | "tw" | null = "hk", timezone = "Asia/Hong_Kong"): Promise<string> {
    return (
      await runtime.query("INSERT INTO workspaces(slug,market,timezone) VALUES($1,$2,$3) RETURNING id", [
        `ws-${randomUUID().slice(0, 8)}`,
        market,
        timezone,
      ])
    ).rows[0].id as string;
  }

  async function user(): Promise<string> {
    return (
      await runtime.query("INSERT INTO app_users(email) VALUES($1) RETURNING id", [`u-${randomUUID().slice(0, 8)}@example.test`])
    ).rows[0].id as string;
  }

  interface OfferOverrides {
    title?: string;
    details?: string;
    price?: number | null;
    currency?: string | null;
    validFrom?: string;
    validUntil?: string;
    status?: string;
    confirmedAt?: string | null;
  }

  // Dates are DB-side offsets from CURRENT_DATE; +/-30 days keeps every case far from the
  // session/workspace time zone boundary.
  async function insertOffer(workspaceId: string, o: OfferOverrides = {}): Promise<string> {
    return (
      await runtime.query(
        `INSERT INTO offers(workspace_id,title,details,price_amount,currency,valid_from,valid_until,status,confirmed_at)
         VALUES($1,$2,$3,$4,$5,${o.validFrom ?? "CURRENT_DATE"},${o.validUntil ?? "CURRENT_DATE + 30"},$6,$7) RETURNING id`,
        [
          workspaceId,
          o.title ?? "Lunch set",
          o.details ?? "Soup and a main course",
          o.price === undefined ? null : o.price,
          o.currency === undefined ? null : o.currency,
          o.status ?? "draft",
          o.confirmedAt ?? null,
        ],
      )
    ).rows[0].id as string;
  }

  async function insertAction(workspaceId: string, offerId: string | null, state: string): Promise<string> {
    return (
      await runtime.query(
        `INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,action_state,offer_id)
         VALUES($1,'offer-instagram-post','{}','{}','{}','low',0,'[]',5,'Beta',$2,$3,$4) RETURNING id`,
        [workspaceId, `dk-${randomUUID()}`, state, offerId],
      )
    ).rows[0].id as string;
  }

  const confirm = (offerId: string, actor: string, revision = 1) =>
    runtime.query("SELECT public.confirm_offer($1,$2,$3) AS r", [offerId, actor, revision]);

  const auditRows = async (offerId: string, event: string) =>
    (await runtime.query("SELECT payload FROM audit_events WHERE entity_id=$1 AND event=$2", [offerId, event])).rows;

  it("offers rejects a price without a currency, an unknown currency, valid_until before valid_from, and confirmed without confirmed_at", async () => {
    const ws = await workspace();
    await expect(insertOffer(ws, { price: 12, currency: null })).rejects.toMatchObject({ code: "23514" });
    await expect(insertOffer(ws, { price: null, currency: "HKD" })).rejects.toMatchObject({ code: "23514" });
    await expect(insertOffer(ws, { price: 12, currency: "USD" })).rejects.toMatchObject({ code: "23514" });
    await expect(insertOffer(ws, { validFrom: "CURRENT_DATE + 5", validUntil: "CURRENT_DATE + 4" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertOffer(ws, { status: "confirmed", confirmedAt: null })).rejects.toMatchObject({ code: "23514" });
    await expect(insertOffer(ws, { title: "" })).rejects.toMatchObject({ code: "23514" });
    await expect(insertOffer(ws, { price: -1, currency: "HKD" })).rejects.toMatchObject({ code: "23514" });
    // A valid row still inserts, so the failures above are the constraints and not the helper.
    await expect(insertOffer(ws, { price: 12, currency: "HKD" })).resolves.toBeTruthy();
  });

  it("confirm_offer confirms the expected revision and writes offer.confirmed", async () => {
    const ws = await workspace();
    const actor = await user();
    const offer = await insertOffer(ws);
    const result = (await confirm(offer, actor)).rows[0].r;
    expect(result).toEqual({ kind: "confirmed", offer_id: offer, revision: 1 });
    const row = (await runtime.query("SELECT status,confirmed_at,confirmed_by FROM offers WHERE id=$1", [offer])).rows[0];
    expect(row.status).toBe("confirmed");
    expect(row.confirmed_at).not.toBeNull();
    expect(row.confirmed_by).toBe(actor);
    const audit = await auditRows(offer, "offer.confirmed");
    expect(audit).toHaveLength(1);
    expect(audit[0].payload).toEqual({ revision: 1 });
    expect(
      (await runtime.query("SELECT entity_type,actor_id,workspace_id FROM audit_events WHERE entity_id=$1", [offer])).rows[0],
    ).toEqual({ entity_type: "offer", actor_id: actor, workspace_id: ws });
  });

  it("confirm_offer refuses a stale revision", async () => {
    const ws = await workspace();
    const offer = await insertOffer(ws);
    await runtime.query("UPDATE offers SET revision = 2 WHERE id=$1", [offer]);
    await expect(confirm(offer, await user(), 1)).rejects.toMatchObject({ code: "P0001", message: "offer_revision_changed" });
    expect((await runtime.query("SELECT status FROM offers WHERE id=$1", [offer])).rows[0].status).toBe("draft");
    expect(await auditRows(offer, "offer.confirmed")).toHaveLength(0);
  });

  it("confirm_offer refuses an unknown offer and a blank title or details", async () => {
    const actor = await user();
    await expect(confirm(randomUUID(), actor)).rejects.toMatchObject({ code: "P0001", message: "offer_not_found" });
    const ws = await workspace();
    // The table CHECK only requires one character, so whitespace is the function's job.
    const blankTitle = await insertOffer(ws, { title: "   " });
    await expect(confirm(blankTitle, actor)).rejects.toMatchObject({ code: "P0001", message: "offer_incomplete" });
    const blankDetails = await insertOffer(ws, { details: " \t " });
    await expect(confirm(blankDetails, actor)).rejects.toMatchObject({ code: "P0001", message: "offer_incomplete" });
  });

  it("confirm_offer refuses a TWD offer in an hk workspace, an HKD offer in a tw workspace, and accepts a price-less offer in either", async () => {
    const actor = await user();
    const hk = await workspace("hk");
    const tw = await workspace("tw", "Asia/Taipei");
    const twdInHk = await insertOffer(hk, { price: 100, currency: "TWD" });
    await expect(confirm(twdInHk, actor)).rejects.toMatchObject({ code: "P0001", message: "offer_currency_market" });
    const hkdInTw = await insertOffer(tw, { price: 100, currency: "HKD" });
    await expect(confirm(hkdInTw, actor)).rejects.toMatchObject({ code: "P0001", message: "offer_currency_market" });
    // A matching currency is accepted.
    const hkdInHk = await insertOffer(hk, { price: 100, currency: "HKD" });
    expect((await confirm(hkdInHk, actor)).rows[0].r.kind).toBe("confirmed");
    const twdInTw = await insertOffer(tw, { price: 100, currency: "TWD" });
    expect((await confirm(twdInTw, actor)).rows[0].r.kind).toBe("confirmed");
    // A price-less offer has no currency to disagree with, in either market.
    expect((await confirm(await insertOffer(hk), actor)).rows[0].r.kind).toBe("confirmed");
    expect((await confirm(await insertOffer(tw), actor)).rows[0].r.kind).toBe("confirmed");
    // A workspace with no market cannot match any currency.
    const noMarket = await workspace(null);
    await expect(confirm(await insertOffer(noMarket, { price: 1, currency: "HKD" }), actor)).rejects.toMatchObject({
      message: "offer_currency_market",
    });
  });

  it("confirm_offer refuses an archived offer and an expired offer", async () => {
    const ws = await workspace();
    const actor = await user();
    const archived = await insertOffer(ws, { status: "archived" });
    await expect(confirm(archived, actor)).rejects.toMatchObject({ code: "P0001", message: "offer_archived" });
    const expired = await insertOffer(ws, { validFrom: "CURRENT_DATE - 60", validUntil: "CURRENT_DATE - 30" });
    await expect(confirm(expired, actor)).rejects.toMatchObject({ code: "P0001", message: "offer_expired" });
    // An offer that has not started yet is usable: promoting ahead is the point.
    const future = await insertOffer(ws, { validFrom: "CURRENT_DATE + 10", validUntil: "CURRENT_DATE + 20" });
    expect((await confirm(future, actor)).rows[0].r.kind).toBe("confirmed");
  });

  it("confirm_offer on an already-confirmed revision returns already-confirmed and writes no second audit row", async () => {
    const ws = await workspace();
    const actor = await user();
    const offer = await insertOffer(ws);
    expect((await confirm(offer, actor)).rows[0].r.kind).toBe("confirmed");
    const confirmedAt = (await runtime.query("SELECT confirmed_at FROM offers WHERE id=$1", [offer])).rows[0].confirmed_at;
    expect((await confirm(offer, await user())).rows[0].r).toEqual({ kind: "already-confirmed", offer_id: offer, revision: 1 });
    expect(await auditRows(offer, "offer.confirmed")).toHaveLength(1);
    const after = (await runtime.query("SELECT confirmed_at,confirmed_by FROM offers WHERE id=$1", [offer])).rows[0];
    expect(after.confirmed_at).toEqual(confirmedAt);
    expect(after.confirmed_by).toBe(actor);
  });

  it("offer_is_expired reads the workspace timezone", async () => {
    const east = await workspace("hk", "Pacific/Kiritimati");
    const west = await workspace("hk", "Pacific/Pago_Pago");
    const expired = async (date: string, ws: string) =>
      (await runtime.query("SELECT public.offer_is_expired($1::date,$2) AS e", [date, ws])).rows[0].e as boolean;
    const t = (await runtime.query("SELECT ((now() AT TIME ZONE 'Pacific/Kiritimati')::date - 1)::text AS t")).rows[0].t as string;
    expect(await expired(t, east)).toBe(true);
    expect(await expired(t, west)).toBe(false);
    for (const [tz, ws] of [["Pacific/Kiritimati", east], ["Pacific/Pago_Pago", west]] as const) {
      const today = (await runtime.query("SELECT (now() AT TIME ZONE $1)::date::text AS d", [tz])).rows[0].d as string;
      expect(await expired(today, ws)).toBe(false);
    }
    // An unknown workspace fails closed.
    expect(await expired(t, randomUUID())).toBe(true);
  });

  it("archive_offer cancels only open actions of that offer", async () => {
    const ws = await workspace();
    const actor = await user();
    const offer = await insertOffer(ws);
    const recommended = await insertAction(ws, offer, "recommended");
    const inProgress = await insertAction(ws, offer, "in_progress");
    const completed = await insertAction(ws, offer, "completed");
    const unrelated = await insertAction(ws, null, "recommended");
    const state = async (id: string) => (await runtime.query("SELECT action_state FROM actions WHERE id=$1", [id])).rows[0].action_state;

    const result = (await runtime.query("SELECT public.archive_offer($1,$2) AS r", [offer, actor])).rows[0].r;
    expect(result).toEqual({ kind: "archived", offer_id: offer, cancelled_actions: 2 });
    expect((await runtime.query("SELECT status FROM offers WHERE id=$1", [offer])).rows[0].status).toBe("archived");
    expect(await state(recommended)).toBe("cancelled");
    expect(await state(inProgress)).toBe("cancelled");
    expect(await state(completed)).toBe("completed");
    expect(await state(unrelated)).toBe("recommended");
    const audit = await auditRows(offer, "offer.archived");
    expect(audit).toHaveLength(1);
    expect(audit[0].payload).toEqual({ cancelled_actions: 2 });

    const again = (await runtime.query("SELECT public.archive_offer($1,$2) AS r", [offer, actor])).rows[0].r;
    expect(again.kind).toBe("already-archived");
    expect(await auditRows(offer, "offer.archived")).toHaveLength(1);
    await expect(runtime.query("SELECT public.archive_offer($1,$2)", [randomUUID(), actor])).rejects.toMatchObject({
      code: "P0001",
      message: "offer_not_found",
    });
  });

  it("archive_offer archives a confirmed offer and clears its confirmation", async () => {
    const ws = await workspace();
    const actor = await user();
    const offer = await insertOffer(ws);
    expect((await confirm(offer, actor)).rows[0].r.kind).toBe("confirmed");
    const result = (await runtime.query("SELECT public.archive_offer($1,$2) AS r", [offer, actor])).rows[0].r;
    expect(result).toEqual({ kind: "archived", offer_id: offer, cancelled_actions: 0 });
    // confirmed_at is non-null exactly when status = 'confirmed'; the offer.confirmed audit row keeps the actor.
    expect((await runtime.query("SELECT status,confirmed_at,confirmed_by FROM offers WHERE id=$1", [offer])).rows[0]).toEqual({
      status: "archived",
      confirmed_at: null,
      confirmed_by: null,
    });
    expect(await auditRows(offer, "offer.confirmed")).toHaveLength(1);
  });

  it("deleting an offer referenced by an action fails, deleting the workspace cascades through both", async () => {
    const ws = await workspace();
    const offer = await insertOffer(ws);
    await insertAction(ws, offer, "recommended");
    await expect(runtime.query("DELETE FROM offers WHERE id=$1", [offer])).rejects.toMatchObject({ code: "23503" });
    await runtime.query("DELETE FROM workspaces WHERE id=$1", [ws]);
    expect((await runtime.query("SELECT count(*)::int AS n FROM offers WHERE id=$1", [offer])).rows[0].n).toBe(0);
    expect((await runtime.query("SELECT count(*)::int AS n FROM actions WHERE workspace_id=$1", [ws])).rows[0].n).toBe(0);
  });

  it("runtime-only privileges: the functions are not executable by PUBLIC and the policy matches the other tables", async () => {
    const names = ["offer_is_expired", "confirm_offer", "archive_offer"];
    const rows = (
      await owner.query(
        `SELECT p.proname, p.prosecdef, p.proconfig, has_function_privilege('sme_app_runtime', p.oid, 'EXECUTE') AS runtime_exec,
                (SELECT count(*)::int FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS public_grants
           FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY($1) ORDER BY p.proname`,
        [names],
      )
    ).rows;
    expect(rows.map((r) => r.proname)).toEqual([...names].sort());
    for (const r of rows) {
      expect(r).toMatchObject({ prosecdef: false, proconfig: ['search_path=""'], runtime_exec: true, public_grants: 0 });
    }
    const policy = (await owner.query("SELECT roles::text[] AS roles, cmd, qual, with_check FROM pg_policies WHERE tablename='offers'")).rows;
    expect(policy).toEqual([{ roles: ["sme_app_runtime"], cmd: "ALL", qual: "true", with_check: "true" }]);
  });

  describe("offerRepository", () => {
    const input = (over: Partial<OfferInput> = {}): OfferInput => ({
      location_id: null,
      title: "Lunch set",
      details: "Soup and a main course",
      terms: "",
      price_amount: 88,
      currency: "HKD",
      valid_from: "2026-10-01",
      valid_until: "2099-12-31",
      claims: ["Halal"],
      prohibited_terms: [],
      asset_id: null,
      ...over,
    });

    it("create reads back through get, converting numeric to number and dates to YYYY-MM-DD", async () => {
      const ws = await workspace();
      const actor = await user();
      const repo = offerRepository(runtime);
      const created = await repo.create(ws, actor, input({ price_amount: 1280.5 }));
      expect(created).toMatchObject({
        workspaceId: ws,
        locationId: null,
        title: "Lunch set",
        priceAmount: 1280.5,
        currency: "HKD",
        validFrom: "2026-10-01",
        validUntil: "2099-12-31",
        claims: ["Halal"],
        status: "draft",
        revision: 1,
        confirmedAt: null,
        expired: false,
      });
      expect(await repo.get(ws, created.id)).toEqual(created);
      expect(await repo.get(await workspace(), created.id)).toBeNull();
    });

    it("update bumps revision, resets to draft, clears confirmation, and reports changed fields", async () => {
      const ws = await workspace();
      const actor = await user();
      const repo = offerRepository(runtime);
      const created = await repo.create(ws, actor, input());
      await repo.confirm(created.id, actor, 1);
      expect((await repo.get(ws, created.id))?.status).toBe("confirmed");

      const result = await repo.update(ws, created.id, 1, input({ title: "Dinner set", price_amount: 88.0, claims: ["Halal", "Fresh"] }));
      expect(result.kind).toBe("updated");
      if (result.kind !== "updated") return;
      expect(result.offer).toMatchObject({ title: "Dinner set", revision: 2, status: "draft", confirmedAt: null, claims: ["Halal", "Fresh"] });
      expect(result.changed).toEqual(["title", "claims"]);
      const row = (await runtime.query("SELECT confirmed_by FROM offers WHERE id=$1", [created.id])).rows[0];
      expect(row.confirmed_by).toBeNull();

    });

    it("an unchanged save keeps the revision and the confirmation (F5)", async () => {
      const ws = await workspace();
      const actor = await user();
      const repo = offerRepository(runtime);
      const created = await repo.create(ws, actor, input({ price_amount: 1280 }));
      await repo.confirm(created.id, actor, 1);
      const confirmed = await repo.get(ws, created.id);
      expect(confirmed?.status).toBe("confirmed");

      // Same facts, with the price written differently (1280.00 is 1280 by value).
      const unchanged = await repo.update(ws, created.id, 1, input({ price_amount: 1280.0 }));
      expect(unchanged).toEqual({ kind: "updated", offer: confirmed, changed: [], cancelledActions: 0 });
      expect(await repo.get(ws, created.id)).toEqual(confirmed);
      const row = (await runtime.query("SELECT confirmed_by FROM offers WHERE id=$1", [created.id])).rows[0];
      expect(row.confirmed_by).toBe(actor);

      // The revision guard still applies to a no-op save.
      expect(await repo.update(ws, created.id, 9, input({ price_amount: 1280 }))).toEqual({ kind: "revision_changed" });
    });

    it("relocating an offer cancels its open actions; an edit that keeps the location does not (F1)", async () => {
      const ws = await workspace();
      const actor = await user();
      const repo = offerRepository(runtime);
      const [l1, l2] = await Promise.all(
        ["one", "two"].map(async (slug) =>
          (await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES($1,$2,$2) RETURNING id", [ws, slug])).rows[0].id as string,
        ),
      );
      const created = await repo.create(ws, actor, input({ location_id: l1 }));
      const open = await insertAction(ws, created.id, "recommended");
      const running = await insertAction(ws, created.id, "in_progress");
      const done = await insertAction(ws, created.id, "completed");
      const other = await insertOffer(ws);
      const otherOpen = await insertAction(ws, other, "recommended");
      const state = async (id: string) => (await runtime.query("SELECT action_state FROM actions WHERE id=$1", [id])).rows[0].action_state as string;

      const kept = await repo.update(ws, created.id, 1, input({ location_id: l1, title: "Dinner set" }));
      expect(kept).toMatchObject({ kind: "updated", changed: ["title"], cancelledActions: 0 });
      expect([await state(open), await state(running), await state(done)]).toEqual(["recommended", "in_progress", "completed"]);

      const moved = await repo.update(ws, created.id, 2, input({ location_id: l2, title: "Dinner set" }));
      expect(moved).toMatchObject({ kind: "updated", changed: ["location_id"], cancelledActions: 2 });
      if (moved.kind === "updated") expect(moved.offer).toMatchObject({ locationId: l2, revision: 3, status: "draft" });
      expect([await state(open), await state(running), await state(done), await state(otherOpen)]).toEqual([
        "cancelled",
        "cancelled",
        "completed",
        "recommended",
      ]);

      // Widening to the whole workspace is a relocation too.
      await insertAction(ws, created.id, "ready");
      expect(await repo.update(ws, created.id, 3, input({ location_id: null, title: "Dinner set" }))).toMatchObject({
        kind: "updated",
        changed: ["location_id"],
        cancelledActions: 1,
      });

      // A refused update (stale revision) cancels nothing.
      const late = await insertAction(ws, created.id, "recommended");
      expect(await repo.update(ws, created.id, 3, input({ location_id: l1 }))).toEqual({ kind: "revision_changed" });
      expect(await state(late)).toBe("recommended");
    });

    it("update with a stale revision returns revision_changed and changes nothing", async () => {
      const ws = await workspace();
      const repo = offerRepository(runtime);
      const created = await repo.create(ws, await user(), input());
      expect(await repo.update(ws, created.id, 7, input({ title: "Changed" }))).toEqual({ kind: "revision_changed" });
      expect(await repo.get(ws, created.id)).toEqual(created);
      expect(await repo.update(ws, randomUUID(), 1, input())).toEqual({ kind: "not_found" });
      expect(await repo.update(await workspace(), created.id, 1, input({ title: "Other workspace" }))).toEqual({ kind: "not_found" });
      expect(await repo.get(ws, created.id)).toEqual(created);
    });

    it("update of an archived offer returns archived", async () => {
      const ws = await workspace();
      const actor = await user();
      const repo = offerRepository(runtime);
      const created = await repo.create(ws, actor, input());
      expect(await repo.archive(created.id, actor)).toEqual({ kind: "archived", cancelledActions: 0 });
      expect(await repo.archive(created.id, actor)).toEqual({ kind: "already-archived", cancelledActions: 0 });
      expect(await repo.update(ws, created.id, 1, input({ title: "Changed" }))).toEqual({ kind: "archived" });
      expect((await repo.get(ws, created.id))?.title).toBe("Lunch set");
    });

    it("get returns expired from the database clock", async () => {
      const ws = await workspace();
      const repo = offerRepository(runtime);
      const past = await insertOffer(ws, { validFrom: "CURRENT_DATE - 30", validUntil: "CURRENT_DATE - 2" });
      const future = await insertOffer(ws, { validFrom: "CURRENT_DATE", validUntil: "CURRENT_DATE + 30" });
      expect((await repo.get(ws, past))?.expired).toBe(true);
      expect((await repo.get(ws, future))?.expired).toBe(false);
      expect((await repo.list(ws)).map((o) => [o.id, o.expired]).sort()).toEqual([[future, false], [past, true]].sort());
    });

    it("confirm maps the SQL messages to OfferError and keeps the confirmed shape", async () => {
      const ws = await workspace("hk");
      const actor = await user();
      const repo = offerRepository(runtime);
      const created = await repo.create(ws, actor, input());
      await expect(repo.confirm(created.id, actor, 9)).rejects.toMatchObject({ name: "OfferError", code: "offer_revision_changed" });
      await expect(repo.confirm(randomUUID(), actor, 1)).rejects.toMatchObject({ code: "offer_not_found" });
      expect(await repo.confirm(created.id, actor, 1)).toEqual({ kind: "confirmed", revision: 1 });
      expect(await repo.confirm(created.id, actor, 1)).toEqual({ kind: "already-confirmed", revision: 1 });
      const twd = await repo.create(ws, actor, input({ currency: "TWD" }));
      await expect(repo.confirm(twd.id, actor, 1)).rejects.toMatchObject({ code: "offer_currency_market" });
      const expired = await insertOffer(ws, { validFrom: "CURRENT_DATE - 30", validUntil: "CURRENT_DATE - 2" });
      await expect(repo.confirm(expired, actor, 1)).rejects.toMatchObject({ code: "offer_expired" });
      await repo.archive(created.id, actor);
      await expect(repo.confirm(created.id, actor, 1)).rejects.toMatchObject({ code: "offer_archived" });
    });

    it("archive reports the actions it cancelled", async () => {
      const ws = await workspace();
      const actor = await user();
      const repo = offerRepository(runtime);
      const created = await repo.create(ws, actor, input());
      await insertAction(ws, created.id, "recommended");
      await insertAction(ws, created.id, "completed");
      expect(await repo.archive(created.id, actor)).toEqual({ kind: "archived", cancelledActions: 1 });
    });

    it("scope returns the stored workspace and location by offer id alone, and null for an unknown id", async () => {
      const ws = await workspace();
      const actor = await user();
      const repo = offerRepository(runtime);
      const location = (
        await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES($1,'main','Main') RETURNING id", [ws])
      ).rows[0].id as string;
      const wide = await repo.create(ws, actor, input());
      const local = await repo.create(ws, actor, input({ location_id: location }));
      expect(await repo.scope(wide.id)).toEqual({ offerId: wide.id, workspaceId: ws, locationId: null, revision: 1 });
      expect(await repo.scope(local.id)).toEqual({ offerId: local.id, workspaceId: ws, locationId: location, revision: 1 });
      expect(await repo.scope(randomUUID())).toBeNull();
    });

    it("list returns newest first and only the workspace's rows", async () => {
      const ws = await workspace();
      const other = await workspace();
      const actor = await user();
      const repo = offerRepository(runtime);
      const first = await repo.create(ws, actor, input({ title: "First" }));
      const second = await repo.create(ws, actor, input({ title: "Second" }));
      const third = await repo.create(ws, actor, input({ title: "Third" }));
      await repo.create(other, actor, input({ title: "Elsewhere" }));
      expect((await repo.list(ws)).map((o) => o.id)).toEqual([third.id, second.id, first.id]);
      expect(await repo.list(randomUUID())).toEqual([]);
    });
  });

  describe("createObjective for an offer (P4.1 task 8)", () => {
    const promotionRow = (workspaceId: string, offerId: string) => ({
      workspace_id: workspaceId,
      location_id: null,
      template_key: "offer-instagram-post",
      source: "owner_objective",
      source_finding_keys: [],
      title: { en: "Promote your offer on Instagram", "zh-HK": "在 Instagram 宣傳你的優惠", "zh-TW": "在 Instagram 宣傳你的優惠" },
      summary: { en: "A caption", "zh-HK": "文案", "zh-TW": "文案" },
      evidence: { factType: "Recommended", source: "Owner offer", value: "", detail: { en: "Lunch set", "zh-HK": "Lunch set", "zh-TW": "Lunch set" }, observedAt: "2026-10-01T00:00:00.000Z" },
      priority: "medium",
      priority_score: 50,
      priority_factors: [],
      effort_minutes: 8,
      required_inputs: ["brand_voice"],
      provided_inputs: {},
      action_state: "recommended",
      measurement_state: "not_eligible",
      capability: "Beta",
      dedupe_key: `offer:${offerId}:offer-instagram-post`,
      offer_id: offerId,
    });

    async function member(workspaceId: string, userId: string, locationScope: string[] | null = null): Promise<Membership> {
      const role = locationScope ? "manager" : "owner";
      const email = `${userId}@example.test`;
      await runtime.query(
        "INSERT INTO workspace_members(workspace_id,user_id,email,role,location_scope,accepted_at) VALUES($1,$2,$3,$4,$5,now())",
        [workspaceId, userId, email, role, locationScope],
      );
      return { workspaceId, workspaceSlug: "fixture", userId, role, email, locationScope };
    }

    const create = (locked: LockedOffer) => {
      const { offer, client } = locked;
      const row = promotionRow(offer.workspaceId, offer.id);
      return actionMutationRepository(client).createObjective({
        ...row, location_id: offer.locationId,
        evidence: { ...row.evidence, detail: { en: offer.title } },
      }, locked);
    };

    const promote = (scope: OfferScope, actor: Membership) =>
      withLockedOffer(scope, actor, "promote", create, runtime);

    // Wait for the second connection to actually queue behind the first.
    async function waitForWaiter(client: PoolClient) {
      for (let attempt = 0; attempt < 200; attempt++) {
        const { rows } = await client.query(
          "SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)) LIMIT 1",
        );
        if (rows.length) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error("offer mutation did not wait for the row lock");
    }

    it("serializes concurrent requests, including upper-case UUIDs, into one canonical action", async () => {
      const ws = await workspace();
      const actor = await member(ws, await user());
      const offer = await insertOffer(ws);
      await confirm(offer, actor.userId);
      const scope = (await offerRepository(runtime).scope(offer.toUpperCase()))!;
      const results = await Promise.all(Array.from({ length: 6 }, () => promote(scope, actor)));
      expect(new Set(results.map(r => r.id)).size).toBe(1);
      expect(results.filter(r => r.created)).toHaveLength(1);
      const rows = (await runtime.query("SELECT id, offer_id, dedupe_key FROM actions WHERE workspace_id=$1", [ws])).rows;
      expect(rows).toEqual([{ id: results[0].id, offer_id: offer, dedupe_key: `offer:${offer}:offer-instagram-post` }]);
    });

    it("relocate, re-confirm, promote: the new action is created at the new location (F1)", async () => {
      const ws = await workspace();
      const actor = await user();
      const offers = offerRepository(runtime);
      const ownerMember = await member(ws, actor);
      const [l1, l2] = await Promise.all(
        ["one", "two"].map(async (slug) =>
          (await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES($1,$2,$2) RETURNING id", [ws, slug])).rows[0].id as string,
        ),
      );
      const offerInput = (location_id: string): OfferInput => ({
        location_id,
        title: "Lunch set",
        details: "Soup and a main course",
        terms: "",
        price_amount: 88,
        currency: "HKD",
        valid_from: "2026-10-01",
        valid_until: "2099-12-31",
        claims: [],
        prohibited_terms: [],
        asset_id: null,
      });
      const offer = await offers.create(ws, actor, offerInput(l1));
      await offers.confirm(offer.id, actor, 1);
      const first = await promote((await offers.scope(offer.id))!, ownerMember);
      expect(first.created).toBe(true);

      const moved = await offers.update(ws, offer.id, 1, offerInput(l2));
      expect(moved).toMatchObject({ kind: "updated", cancelledActions: 1 });
      await offers.confirm(offer.id, actor, 2);
      const second = await promote((await offers.scope(offer.id))!, ownerMember);
      expect(second.created).toBe(true);
      expect(second.id).not.toBe(first.id);
      const rows = (await runtime.query("SELECT id, location_id, action_state FROM actions WHERE offer_id=$1 ORDER BY action_state", [offer.id])).rows;
      expect(rows).toEqual([
        { id: first.id, location_id: l1, action_state: "cancelled" },
        { id: second.id, location_id: l2, action_state: "recommended" },
      ]);
    });

    it("rejects direct, draft, expired and archived creation, even when the old key is free", async () => {
      const ws = await workspace();
      const actor = await member(ws, await user());
      const offer = await insertOffer(ws);
      const repo = offerRepository(runtime);
      const scope = (await repo.scope(offer))!;
      await expect(actionMutationRepository(runtime).createObjective(promotionRow(ws, offer))).rejects.toMatchObject({ code: "offer_inactive" });
      await expect(promote(scope, actor)).rejects.toMatchObject({ code: "offer_inactive" });
      const expired = await insertOffer(ws, {
        validFrom: "CURRENT_DATE - 30", validUntil: "CURRENT_DATE - 5", status: "confirmed", confirmedAt: new Date().toISOString(),
      });
      await expect(promote((await repo.scope(expired))!, actor)).rejects.toMatchObject({ code: "offer_expired" });
      await confirm(offer, actor.userId);
      const first = await promote(scope, actor);
      await withLockedOffer(scope, actor, "manage", async ({ client }) => {
        await offerRepository(client).archive(offer, actor.userId);
      }, runtime);
      await expect(promote(scope, actor)).rejects.toMatchObject({ code: "offer_inactive" });
      expect((await runtime.query("SELECT id, action_state FROM actions WHERE offer_id=$1", [offer])).rows)
        .toEqual([{ id: first.id, action_state: "cancelled" }]);
    });

    it("refreshes current evidence on a valid legacy action and refuses a mismatched location", async () => {
      const ws = await workspace();
      const actor = await member(ws, await user());
      const offer = await insertOffer(ws);
      const repo = offerRepository(runtime);
      await confirm(offer, actor.userId);
      const first = await promote((await repo.scope(offer))!, actor);
      await runtime.query("UPDATE actions SET dedupe_key=upper(dedupe_key) WHERE id=$1", [first.id]);
      await runtime.query("UPDATE offers SET title='New lunch', revision=revision+1, status='draft', confirmed_at=NULL WHERE id=$1", [offer]);
      await confirm(offer, actor.userId, 2);
      const scope = (await repo.scope(offer))!;
      expect(await promote(scope, actor)).toEqual({ id: first.id, created: false });
      const [action] = (await runtime.query("SELECT dedupe_key, evidence FROM actions WHERE id=$1", [first.id])).rows;
      expect(action.dedupe_key).toBe(`offer:${offer}:offer-instagram-post`);
      expect(action.evidence).toMatchObject({ offer_revision: 2, detail: { en: "New lunch" } });
      const location = (await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES ($1,'old','Old') RETURNING id", [ws])).rows[0].id;
      await runtime.query("UPDATE actions SET location_id=$2 WHERE id=$1", [first.id, location]);
      await expect(promote(scope, actor)).rejects.toMatchObject({ code: "offer_changed" });
    });

    it("rejects stale manager archive and promotion after a competing relocation and re-confirmation", async () => {
      const ws = await workspace();
      const [old, next] = (await runtime.query(
        "INSERT INTO locations(workspace_id,slug,name) VALUES ($1,'old','Old'),($1,'next','Next') RETURNING id", [ws],
      )).rows.map(row => row.id as string);
      const manager = await member(ws, await user(), [old]);
      const actor = await member(ws, await user());
      const id = await insertOffer(ws);
      await runtime.query("UPDATE offers SET location_id=$2 WHERE id=$1", [id, old]);
      await confirm(id, actor.userId);
      const scope = (await offerRepository(runtime).scope(id))!;
      const blocker = await runtime.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("UPDATE offers SET location_id=$2, revision=revision+1, status='draft', confirmed_at=NULL WHERE id=$1", [id, next]);
        await blocker.query("SELECT public.confirm_offer($1,$2,2)", [id, actor.userId]);
        const archive = withLockedOffer(scope, manager, "manage",
          ({ client }) => offerRepository(client).archive(id, manager.userId), runtime);
        const checks = Promise.all([
          expect(archive).rejects.toMatchObject({ code: "offer_revision_changed" }),
          expect(promote(scope, actor)).rejects.toMatchObject({ code: "offer_changed" }),
        ]);
        await waitForWaiter(blocker);
        await blocker.query("COMMIT");
        await checks;
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
      expect(await offerRepository(runtime).get(ws, id)).toMatchObject({ locationId: next, revision: 2, status: "confirmed" });
      expect(await auditRows(id, "offer.archived")).toHaveLength(0);
      expect((await runtime.query("SELECT id FROM actions WHERE offer_id=$1", [id])).rows).toHaveLength(0);
    });

    it("rolls back the first promotion if the second channel fails", async () => {
      const ws = await workspace();
      const actor = await member(ws, await user());
      const id = await insertOffer(ws);
      await confirm(id, actor.userId);
      const scope = (await offerRepository(runtime).scope(id))!;
      await expect(withLockedOffer(scope, actor, "promote", async locked => {
        const first = await create(locked);
        expect(first.created).toBe(true);
        const row = promotionRow(ws, id);
        // Second channel references a different location. Reject the entire batch.
        await actionMutationRepository(locked.client).createObjective({
          ...row, location_id: randomUUID(), template_key: "offer-google-post", dedupe_key: `offer:${id}:offer-google-post`,
        }, locked);
      }, runtime)).rejects.toMatchObject({ code: "offer_changed" });
      expect((await runtime.query("SELECT id FROM actions WHERE offer_id=$1", [id])).rows).toHaveLength(0);
    });

    it("rechecks accepted membership after the promotion waits for a concurrent revocation", async () => {
      const ws = await workspace();
      const ownerMember = await member(ws, await user());
      const location = (await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES ($1,'shop','Shop') RETURNING id", [ws])).rows[0].id;
      const actor = await member(ws, await user(), [location]);
      const id = await insertOffer(ws);
      await runtime.query("UPDATE offers SET location_id=$2 WHERE id=$1", [id, location]);
      await confirm(id, ownerMember.userId);
      const scope = (await offerRepository(runtime).scope(id))!;
      const blocker = await runtime.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("DELETE FROM workspace_members WHERE user_id=$1 AND workspace_id=$2", [actor.userId, ws]);
        const pending = expect(promote(scope, actor)).rejects.toMatchObject({ code: "forbidden" });
        await waitForWaiter(blocker);
        await blocker.query("COMMIT");
        await pending;
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
      expect((await runtime.query("SELECT id FROM actions WHERE offer_id=$1", [id])).rows).toHaveLength(0);
    });

    it("a relocation queued behind promotion sees and cancels the new action", async () => {
      const ws = await workspace();
      const actor = await member(ws, await user());
      const id = await insertOffer(ws);
      await confirm(id, actor.userId);
      const scope = (await offerRepository(runtime).scope(id))!;
      const location = (await runtime.query("INSERT INTO locations(workspace_id,slug,name) VALUES ($1,'next','Next') RETURNING id", [ws])).rows[0].id;
      const move = () => withLockedOffer(scope, actor, "manage", ({ client }) => offerRepository(client).update(ws, id, 1, {
        location_id: location, title: "Lunch", details: "New lunch", terms: "", price_amount: null, currency: null,
        valid_from: "2026-01-01", valid_until: "2099-12-31", claims: [], prohibited_terms: [], asset_id: null,
      }), runtime);
      let pending: ReturnType<typeof move> | undefined;
      const action = await withLockedOffer(scope, actor, "promote", async locked => {
        pending = move();
        await waitForWaiter(locked.client);
        return create(locked);
      }, runtime);
      expect(await pending).toMatchObject({ kind: "updated", cancelledActions: 1 });
      expect((await runtime.query("SELECT action_state FROM actions WHERE id=$1", [action.id])).rows[0].action_state).toBe("cancelled");
    });
  });
});
