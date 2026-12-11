import { beforeEach, describe, expect, it, vi } from "vitest";

import { defaultBrand, getBrand, mergeBrandFacts, parseBrandBody, parseFactsPatch, putBrand } from "./brand";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  row: null as Row | null,
  upserts: [] as Row[],
  audits: [] as Row[],
  conflicts: 0,
  expected: [] as Array<string | null>,
}));

vi.mock("@/lib/repositories/brand", () => ({ brandRepository: () => ({
  get: async () => state.row,
  history: async () => [],
  saveBrandRevision: async (input:{workspaceId:string;profile:Row;expectedRevisionId:string|null}) => {
    if (state.conflicts > 0) { state.conflicts -= 1; throw new Error("brand_revision_conflict"); }
    state.expected.push(input.expectedRevisionId);
    const row={workspace_id:input.workspaceId,...input.profile,updated_at:"2026-09-04T09:00:00.000Z",current_revision_id:"revision-fixture"};state.upserts.push(row);return {profile:row,revisionId:"revision-fixture"};
  },
}) }));
vi.mock("@/lib/repositories/claims", () => ({ recordClaimAuditEvent: async (row: Row) => { state.audits.push(row); } }));

beforeEach(() => {
  state.row = null;
  state.upserts = [];
  state.audits = [];
  state.conflicts = 0;
  state.expected = [];
});

const VALID = { voice: "professional", approved_claims: ["Est. 1998", " Est. 1998 ", ""], prohibited_terms: ["best"], languages: ["zh-HK", "en"], facts: { opening_hours: "11:00-22:00" } };

describe("parseBrandBody", () => {
  it("accepts a well-formed body, trimming and deduplicating list entries", () => {
    expect(parseBrandBody(VALID)).toEqual({
      ok: true,
      brand: { voice: "professional", approved_claims: ["Est. 1998"], prohibited_terms: ["best"], languages: ["zh-HK", "en"], facts: { opening_hours: "11:00-22:00" } },
    });
  });

  it("rejects an unknown voice, language, oversized lists and non-string facts", () => {
    expect(parseBrandBody({ ...VALID, voice: "shouty" })).toMatchObject({ ok: false, error: expect.stringContaining("voice") });
    expect(parseBrandBody({ ...VALID, languages: ["fr"] })).toMatchObject({ ok: false, error: expect.stringContaining("languages") });
    expect(parseBrandBody({ ...VALID, languages: [] })).toMatchObject({ ok: false, error: expect.stringContaining("languages") });
    expect(parseBrandBody({ ...VALID, approved_claims: Array.from({ length: 51 }, () => "x") })).toMatchObject({ ok: false });
    expect(parseBrandBody({ ...VALID, prohibited_terms: [1] })).toMatchObject({ ok: false });
    expect(parseBrandBody({ ...VALID, facts: { a: 1 } })).toMatchObject({ ok: false, error: expect.stringContaining("facts") });
    expect(parseBrandBody({ ...VALID, facts: [] })).toMatchObject({ ok: false });
  });

  it("defaults omitted lists to empty", () => {
    expect(parseBrandBody({ voice: "warm", languages: ["zh-TW"] })).toEqual({
      ok: true,
      brand: { voice: "warm", approved_claims: [], prohibited_terms: [], languages: ["zh-TW"], facts: {} },
    });
  });
});

describe("getBrand", () => {
  it("returns the defaults when no row exists yet", async () => {
    expect(await getBrand("ws-1")).toEqual(defaultBrand("ws-1"));
  });

  it("shapes a stored row and drops unknown values", async () => {
    state.row = { workspace_id: "ws-1", voice: "direct", approved_claims: ["a"], prohibited_terms: null, languages: ["en", "fr"], facts: { k: "v", n: 1 }, updated_at: "2026-09-04T00:00:00Z" };
    expect(await getBrand("ws-1")).toEqual({
      workspaceId: "ws-1",revisionId:null,revisions:[],
      voice: "direct",
      voiceConfigured: true,
      approvedClaims: ["a"],
      prohibitedTerms: [],
      languages: ["en"],
      facts: { k: "v" },
      updatedAt: "2026-09-04T00:00:00Z",
    });
  });

  it.each([null, "unrecognised"])("keeps an existing profile with %s voice distinguishable from configured warm", async (voice) => {
    state.row = { workspace_id: "ws-1", voice, approved_claims: ["Keep"], prohibited_terms: ["Never"],
      languages: ["en"], facts: { hours: "11-22" }, updated_at: "2026-10-15T00:00:00Z" };
    expect(await getBrand("ws-1")).toMatchObject({
      voiceConfigured: false, approvedClaims: ["Keep"], prohibitedTerms: ["Never"],
      languages: ["en"], facts: { hours: "11-22" },
    });
  });
});

describe("putBrand", () => {
  it("saves a revision and records brand.updated with its id", async () => {
    const parsed = parseBrandBody(VALID);
    if (!parsed.ok) throw new Error("fixture invalid");
    const brand = await putBrand({ workspaceId: "ws-1", actorId: "user-1", brand: parsed.brand, locale: "en", now: new Date("2026-09-04T09:00:00Z") });
    expect(state.upserts[0]).toMatchObject({ workspace_id: "ws-1", voice: "professional", approved_claims: ["Est. 1998"], languages: ["zh-HK", "en"], facts: { opening_hours: "11:00-22:00" }, updated_at: "2026-09-04T09:00:00.000Z" });
    expect(brand).toMatchObject({ workspaceId: "ws-1", voice: "professional", approvedClaims: ["Est. 1998"], updatedAt: "2026-09-04T09:00:00.000Z" });
    expect(state.audits[0]).toMatchObject({
      workspace_id: "ws-1",
      actor_type: "user",
      actor_id: "user-1",
      event: "brand.updated",
      entity_type: "brand_profile",
      entity_id: "ws-1",
      payload: { locale: "en", voice: "professional", languages: ["zh-HK", "en"], approved_claims: 1, prohibited_terms: 1, facts: 1 },
    });
  });
});

describe("parseFactsPatch", () => {
  it("accepts string facts and trims keys and values", () => {
    expect(parseFactsPatch({ facts: { " phone ": " +852 2345 6789 " } })).toEqual({ ok: true, facts: { phone: "+852 2345 6789" } });
  });
  it.each([
    [{}, "at least one"],
    [{ facts: {} }, "at least one"],
    [{ facts: { phone: "" } }, "empty"],
    [{ facts: { " ": "x" } }, "at least one"],
    [{ facts: { phone: 1 } }, "strings"],
    [{ facts: ["x"] }, "object"],
  ])("rejects %j", (raw, message) => {
    expect(parseFactsPatch(raw)).toMatchObject({ ok: false, error: expect.stringContaining(message) });
  });
});

describe("mergeBrandFacts", () => {
  const saved = { workspace_id: "ws-1", voice: "playful", approved_claims: ["Family-run"], prohibited_terms: ["best"], languages: ["en"], facts: { seats: "40", phone: "old" }, updated_at: "2026-09-01T00:00:00.000Z", current_revision_id: "rev-1" };

  it("adds and updates facts, keeps the rest of the profile and writes against the revision it read", async () => {
    state.row = saved;
    const brand = await mergeBrandFacts({ workspaceId: "ws-1", actorId: "user-1", facts: { phone: "+852 2345 6789", opening_hours: "11:00-21:00" } });
    expect(brand.facts).toEqual({ seats: "40", phone: "+852 2345 6789", opening_hours: "11:00-21:00" });
    expect(state.upserts[0]).toMatchObject({ voice: "playful", approved_claims: ["Family-run"], prohibited_terms: ["best"], languages: ["en"] });
    expect(state.expected).toEqual(["rev-1"]);
    expect(state.audits).toHaveLength(1);
  });

  it("retries once on a concurrent save, then gives up", async () => {
    state.row = saved;
    state.conflicts = 1;
    await expect(mergeBrandFacts({ workspaceId: "ws-1", actorId: "user-1", facts: { phone: "1" } })).resolves.toBeTruthy();
    state.conflicts = 2;
    await expect(mergeBrandFacts({ workspaceId: "ws-1", actorId: "user-1", facts: { phone: "1" } })).rejects.toThrow("brand_revision_conflict");
  });

  it("never creates a profile, so it never picks a voice for the owner", async () => {
    state.row = null;
    await expect(mergeBrandFacts({ workspaceId: "ws-1", actorId: "user-1", facts: { phone: "1" } })).rejects.toThrow("brand_profile_unset");
    expect(state.upserts).toHaveLength(0);
  });

  it("refuses to go past the facts limit", async () => {
    state.row = { ...saved, facts: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, "v"])) };
    await expect(mergeBrandFacts({ workspaceId: "ws-1", actorId: "user-1", facts: { phone: "1" } })).rejects.toThrow("brand_facts_full");
  });
});
