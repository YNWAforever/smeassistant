import { describe, expect, it, vi } from "vitest";
import { LEGAL_POLICY_VERSION } from "@/lib/legal/policy";
import { SCAN_CONSENT_TYPE } from "./consent";
import { buildScanJobInsert, insertScanJob, parseScanStartBody, type ScanStartInput } from "./start-job";
import { ScanBudgetRefusal } from "@/lib/budgets/scan";

vi.mock("@/lib/db/client", () => ({
  getPool: () => {
    throw new Error("start-job tests must inject a client");
  },
}));

const validBody = {
  locale: "en",
  market: "HK",
  business_name: " Happy Cafe ",
  place_id: "place-123",
  place_match_confidence: "high",
  continue_without_place: false,
  website_url: "",
  ig_handle: "@happy.cafe",
  ig_match_provenance: "picker_confirmed",
  industry: "restaurant",
  district: "Central",
  objective: "more_leads",
  public_evidence_consent: true,
  consent_policy_version: LEGAL_POLICY_VERSION,
};

const consent = { consentType: SCAN_CONSENT_TYPE, granted: true, policyVersion: LEGAL_POLICY_VERSION, locale: "en" } as const;

function parsed(overrides: Record<string, unknown> = {}): ScanStartInput {
  const result = parseScanStartBody({ ...validBody, ...overrides });
  if (!result.ok) throw new Error(result.error);
  return result.input;
}

describe("parseScanStartBody", () => {
  it("normalizes upstream's fields", () => {
    expect(parsed()).toEqual({
      businessName: "Happy Cafe",
      instagramHandle: "happy.cafe",
      instagramMatchProvenance: "picker_confirmed",
      websiteUrl: "",
      industry: "restaurant",
      district: "Central",
      locale: "en",
      market: "HK",
      objective: "more_leads",
      placeId: "place-123",
      dataId: null,
      dataCid: null,
      placeMatchConfidence: "high",
      provider: "serpapi",
      manualEntry: false,
      alternateNames: [],
      address: "",
      mapsUrl: "",
      facebookUrl: "",
      parentJobId: null,
      userRole: null,
      intent: null,
    });
  });

  it("trims and bounds the market labels and objective without coercing non-strings", () => {
    const input = parsed({ industry: "  restaurant  ", district: "  Central  ", objective: " more_leads " });
    expect(input).toMatchObject({ industry: "restaurant", district: "Central", objective: "more_leads" });
    for (const override of [
      { industry: "   " },
      { industry: ["restaurant"] },
      { industry: "x".repeat(201) },
      { district: "   " },
      { district: 123 },
      { district: "x".repeat(201) },
      { objective: ["more_leads"] },
    ]) {
      const expected = "objective" in override ? "objective is invalid" : "industry and district are required";
      expect(parseScanStartBody({ ...validBody, ...override })).toEqual({ ok: false, error: expected });
    }
  });

  it("accepts a known template key as intent and drops an unrecognised one (item 8)", () => {
    expect(parsed({ intent: "review-response" }).intent).toBe("review-response");
    expect(parsed({ intent: "not-a-real-template" }).intent).toBeNull();
    expect(parsed({ intent: 123 }).intent).toBeNull();
    expect(parsed().intent).toBeNull();
  });

  it.each([
    [{ business_name: "" }, "business_name is required"],
    [{ market: "US" }, "market must be HK or TW"],
    [{ district: "" }, "industry and district are required"],
    [{ locale: "fr" }, "locale is invalid"],
    [{ objective: "world_domination" }, "objective is invalid"],
    [{ place_id: null, place_match_confidence: null }, "confirm a SerpApi business or use manual entry"],
    [{ manual_entry: true, continue_without_place: false }, "confirm a SerpApi business or use manual entry"],
    [{ maps_url: "javascript:alert(1)" }, "confirm a SerpApi business or use manual entry"],
    [{ parent_job_id: "not-a-uuid" }, "parent_job_id is invalid"],
  ])("rejects %j with upstream's error", (override, error) => {
    expect(parseScanStartBody({ ...validBody, ...override })).toEqual({ ok: false, error });
  });

  it("treats a non-object body as empty input", () => {
    expect(parseScanStartBody(null)).toEqual({ ok: false, error: "business_name is required" });
    expect(parseScanStartBody(["x"])).toEqual({ ok: false, error: "business_name is required" });
  });

  it("accepts manual entry without provider identifiers", () => {
    const input = parsed({ place_id: null, place_match_confidence: null, manual_entry: true, continue_without_place: true });
    expect(input).toMatchObject({ provider: null, manualEntry: true, placeId: null, placeMatchConfidence: null });
  });
});

describe("buildScanJobInsert", () => {
  it("builds upstream's audit_jobs row with a fresh share slug and no attribution keys", () => {
    const row = buildScanJobInsert(parsed());
    expect(row).toMatchObject({
      business_name: "Happy Cafe",
      ig_handle: "happy.cafe",
      website_url: null,
      status: "queued",
      region: "hk",
      business_objective: "more_leads",
      place_id: "place-123",
      place_match_confidence: "high",
      parent_job_id: null,
      input_snapshot: expect.objectContaining({ version: 2, instagramMatchProvenance: "picker_confirmed", continueWithoutPlace: false }),
    });
    expect(row.share_slug).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(row).not.toHaveProperty("workspace_id");
    expect(row).not.toHaveProperty("location_id");
    expect(buildScanJobInsert(parsed()).share_slug).not.toBe(row.share_slug);
  });

  it("writes place_match_confidence to the column only alongside a place_id", () => {
    const row = buildScanJobInsert(parsed({ place_id: null, data_id: "0x1:0x2", place_match_confidence: "medium" }));
    expect(row.place_id).toBeNull();
    expect(row.place_match_confidence).toBeNull();
    expect((row.input_snapshot as Record<string, unknown>).placeMatchConfidence).toBe("medium");
  });

  it("carries the picked outcome intent into input_snapshot for the claim route to read back (item 8)", () => {
    const row = buildScanJobInsert(parsed({ intent: "visibility-content" }));
    expect((row.input_snapshot as Record<string, unknown>).intent).toBe("visibility-content");
    expect((buildScanJobInsert(parsed()).input_snapshot as Record<string, unknown>).intent).toBeNull();
  });

  it("adds server-side attribution only when it is supplied", () => {
    expect(buildScanJobInsert(parsed(), { workspaceId: "ws-1" })).toMatchObject({ workspace_id: "ws-1" });
    expect(buildScanJobInsert(parsed(), { workspaceId: "ws-1" })).not.toHaveProperty("location_id");
    expect(buildScanJobInsert(parsed(), { workspaceId: "ws-1", locationId: "loc-1" })).toMatchObject({
      workspace_id: "ws-1",
      location_id: "loc-1",
    });
    expect(buildScanJobInsert(parsed(), { workspaceId: null, locationId: null })).not.toHaveProperty("workspace_id");
  });
});

describe("scan consent",()=>{
 it("refuses a body with no consent, without disturbing any other error's precedence",()=>{
  expect(parseScanStartBody({...validBody,public_evidence_consent:undefined})).toEqual({ok:false,error:"public evidence consent is required"});
  expect(parseScanStartBody({...validBody,consent_policy_version:undefined})).toEqual({ok:false,error:"consent_policy_version is required"});
  // Consent is checked last, so an earlier problem still reports itself.
  expect(parseScanStartBody({...validBody,public_evidence_consent:undefined,business_name:""})).toEqual({ok:false,error:"business_name is required"});
 });
 it("refuses a version the deployment does not publish",()=>{
  expect(parseScanStartBody({...validBody,consent_policy_version:"2026-07-14"})).toEqual({ok:false,error:"consent_policy_stale",status:409});
 });
 it("returns the server-resolved consent alongside the input",()=>{
  const result=parseScanStartBody(validBody);
  expect(result.ok&&result.consent).toEqual({consentType:"public_evidence",granted:true,policyVersion:LEGAL_POLICY_VERSION,locale:"en"});
 });
});

describe("insertScanJob",()=>{
 it("inserts the job, its consent and its scan_started through the repository",async()=>{const insert=vi.fn().mockResolvedValue({id:"job-1"});const started={name:"scan_started",properties:{market:parsed().market,locale:parsed().locale}};expect(await insertScanJob(parsed(),consent,{anonymousSessionId:"session-1"},{workspaceId:"ws-1"},{insert})).toEqual({ok:true,jobId:"job-1",startedEvent:started});expect(insert).toHaveBeenCalledWith(expect.objectContaining({workspace_id:"ws-1",status:"queued"}),{consent_type:"public_evidence",granted:true,policy_version:LEGAL_POLICY_VERSION,locale:"en"},{anonymousSessionId:"session-1",event:started});});
 it("sanitizes database failures instead of throwing",async()=>{const insert=vi.fn().mockRejectedValue(Error("postgresql://user:secret@host/db"));expect(await insertScanJob(parsed(),consent,{anonymousSessionId:"session-1"},{},{insert})).toEqual({ok:false,error:Error("scan_persistence_unavailable")});});
 it("refuses an event the engine would reject before touching the repository",async()=>{const insert=vi.fn();expect(await insertScanJob({...parsed(),market:"hk" as never},consent,{anonymousSessionId:"session-1"},{},{insert})).toEqual({ok:false,error:Error("scan_event_invalid")});expect(insert).not.toHaveBeenCalled();});
 it("passes a budget refusal through as itself, not as a persistence failure",async()=>{const refusal=new ScanBudgetRefusal("scan_global");const insert=vi.fn().mockRejectedValue(refusal);const result=await insertScanJob(parsed(),consent,{anonymousSessionId:"session-1"},{},{insert});expect(result.ok).toBe(false);if(!result.ok)expect(result.error).toBe(refusal);});
});
