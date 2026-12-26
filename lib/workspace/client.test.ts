// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  approveVersion,
  clearExportIntents,
  confirmInstagramHandle,
  createObjectiveAction,
  createPromotions,
  decideVersion,
  exportVersion,
  forgetIdempotencyKey,
  getOpenPack,
  idempotencyKeyFor,
  inviteMember,
  markApplied,
  retractApplied,
  mintIdempotencyKey,
  pageLocale,
  recordCopyFollowUp,
  removeMember,
  rescanLocation,
  runAction,
  saveBrand,
  saveNotificationPreferences,
  saveVersion,
  setAssetRights,
  startPack,
  updateAction,
  updateMember,
  uploadAsset,
} from "./client";

const fetchMock = vi.fn();

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function lastCall(): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, init };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  window.sessionStorage.clear();
  Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mutation helpers", () => {
  it("enrolls the device mode once and never overrides it on an answer", async () => {
    const target = { versionId: "v3", locale: "en", mode: "export" as const };
    fetchMock.mockResolvedValueOnce(reply(200, { id: "41" })).mockResolvedValueOnce(reply(200, { id: "42" }));
    await recordCopyFollowUp("action", { ...target, decision: "pending" });
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ ...target, decision: "pending" });
    await recordCopyFollowUp("action", { ...target, decision: "later", expectedRecordId: "41" });
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ versionId: "v3", locale: "en", decision: "later", expectedRecordId: "41" });
  });
  it("sends one selected promotion and keeps the brief inside the explicit run command", async () => {
    const scope = { conversationId: "chat", expectedOfferRevision: 2 };
    fetchMock.mockResolvedValueOnce(reply(201, { actions: [] })).mockResolvedValueOnce(reply(200, { runId: "run", state: "running", replayed: true }));
    await createPromotions("offer", ["google"], scope);
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ channels: ["google"], ...scope });
    const campaign = { ...scope, requestId: "req", baseVersionId: null, offerId: "offer", channel: "google" as const, brief: { goal: "Lunch" } };
    expect(await runAction("task", { campaign })).toMatchObject({ ok: true, data: { replayed: true, state: "running" } });
    expect(lastCall().url).toBe("/api/actions/task/run");
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ campaign });
  });
  it("pins edits, approval, delivery and task-wide reports to the mounted member outside the payload", async () => {
    const actor = { userId: "member-1", revoke: vi.fn() };
    fetchMock.mockImplementation(() => Promise.resolve(reply(403, { error: "actor_changed" })));
    await saveVersion("task", { body: "Edited draft", base_version_id: "v1" }, actor);
    await approveVersion("v1", undefined, actor);
    await exportVersion("v1", "copy", actor);
    await recordCopyFollowUp("task", { versionId: "v1", decision: "pending", locale: "en" }, actor);
    await markApplied("task", { output_version_id: "v1" }, actor);
    await retractApplied("task", actor);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init.headers).get("x-sme-expected-actor")).toBe("member-1");
      expect(String(init.body)).not.toContain("member-1");
    }
    expect(actor.revoke).toHaveBeenCalledTimes(6);
  });

  it("posts a run and returns the parsed body", async () => {
    fetchMock.mockResolvedValue(reply(200, { runId: "r1", state: "succeeded", versionId: "v1", versionNo: 1 }));
    const result = await runAction("a1", { inputs: { text_only: true } });
    expect(result).toEqual({ ok: true, data: { runId: "r1", state: "succeeded", versionId: "v1", versionNo: 1 } });
    const { url, init } = lastCall();
    expect(url).toBe("/api/actions/a1/run");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ inputs: { text_only: true } });
  });

  it("sends the page's locale so the server answers in the owner's language", async () => {
    window.history.pushState({}, "", "/en/owner/shop/actions/a1");
    fetchMock.mockResolvedValue(reply(200, { runId: "r1", state: "failed", error: "AI drafting is unavailable right now" }));
    await runAction("a1");
    const headers = new Headers(lastCall().init.headers);
    expect(headers.get("x-sme-locale")).toBe("en");
    expect(headers.get("content-type")).toBe("application/json");

    window.history.pushState({}, "", "/zh-TW/owner/shop");
    await updateAction("a1", { provided_inputs: { brand_voice: "warm" } });
    expect(new Headers(lastCall().init.headers).get("x-sme-locale")).toBe("zh-TW");
    window.history.pushState({}, "", "/");
  });

  it("reads the locale only from a real locale segment", () => {
    expect(pageLocale("/en/owner/shop")).toBe("en");
    expect(pageLocale("/zh-HK")).toBe("zh-HK");
    expect(pageLocale("/fr/owner/shop")).toBeNull();
    expect(pageLocale("/")).toBeNull();
  });

  it("maps a 409 to { ok: false, status, error } using the server's error code", async () => {
    fetchMock.mockResolvedValue(reply(409, { error: "version_conflict" }));
    const result = await saveVersion("a1", { body: "text", base_version_id: "v1" });
    expect(result).toEqual({ ok: false, status: 409, error: "version_conflict" });
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ body: "text", base_version_id: "v1" });
  });

  it("never throws: a network failure and a non-JSON error body both come back as ok:false", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await approveVersion("v1", "looks good")).toEqual({ ok: false, status: 0, error: "network" });
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 502 }));
    expect(await decideVersion("v1", "rejected")).toEqual({ ok: false, status: 502, error: "http_502" });
  });

  it("refuses to call fetch while the browser is offline", async () => {
    Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
    expect(await updateAction("a1", { provided_inputs: { brand_voice: "warm" } })).toEqual({ ok: false, status: 0, error: "offline" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("routes decisions, patches and objective actions to the contract paths", async () => {
    fetchMock.mockResolvedValue(reply(200, { state: "changes_requested" }));
    await decideVersion("v9", "changes_requested", "tone");
    expect(lastCall().url).toBe("/api/versions/v9/request-changes");
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ comment: "tone" });

    fetchMock.mockResolvedValue(reply(200, { action: { id: "a1" } }));
    await updateAction("a1", { provided_inputs: { brand_voice: "warm" } });
    expect(lastCall().url).toBe("/api/actions/a1");
    expect(lastCall().init.method).toBe("PATCH");

    fetchMock.mockResolvedValue(reply(201, { actionId: "a2", runId: "r2" }));
    const created = await createObjectiveAction({ workspace_id: "ws", template_key: "social-post", location_id: "loc", objective: "Lunch set", run: true });
    expect(created).toEqual({ ok: true, data: { actionId: "a2", runId: "r2" } });
    expect(lastCall().url).toBe("/api/actions");
  });

  it("uploads assets as multipart and patches rights as JSON", async () => {
    fetchMock.mockResolvedValue(reply(201, { assetId: "as1", signedUrl: "https://signed" }));
    const file = new File([new Uint8Array([1, 2, 3])], "lunch.jpg", { type: "image/jpeg" });
    const upload = await uploadAsset("ws", { file, kind: "image", location_id: "loc", alt_text: "Lunch set" });
    expect(upload).toEqual({ ok: true, data: { assetId: "as1", signedUrl: "https://signed" } });
    const form = lastCall().init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("kind")).toBe("image");
    expect(form.get("location_id")).toBe("loc");
    expect((form.get("file") as File).name).toBe("lunch.jpg");

    fetchMock.mockResolvedValue(reply(200, { ok: true, rights_status: "approved", rights_confirmed_at: "2026-09-03T00:00:00Z" }));
    await setAssetRights("ws", "as1", { rights_status: "approved" });
    expect(lastCall().url).toBe("/api/workspaces/ws/assets/as1");
    expect(lastCall().init.method).toBe("PATCH");
  });
});

describe("export idempotency key", () => {
  const actor = { userId: "member", workspaceId: "shop", revoke: vi.fn() };
  const target = { versionId: "v1", mode: "copy" };
  const receipt = { deliveryId: "delivery", counted: false, receiptCounted: true,
    usage: { period: "2026-12", approved_deliveries: 3, allowance: 3 } };

  it("QA20 recovers a committed receipt immediately after a lost response without a second mutation", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { ...target, receipt: null }))
      .mockRejectedValueOnce(new TypeError("fixture response lost"))
      .mockResolvedValueOnce(reply(200, { ...target, receipt }));
    expect(await exportVersion("v1", "copy", actor)).toEqual({ ok: true, data: { ...receipt, needsGesture: true } });
    const key = JSON.parse(fetchMock.mock.calls[1][1].body).idempotency_key;
    expect(new Headers(lastCall().init.headers).get("x-sme-export-key")).toBe(key);
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "POST", "GET"]);
  });

  it.each(["503", "network", "malformed"])("QA20 keeps the same intent after %s and reads it back after tab storage loss", async failure => {
    fetchMock.mockResolvedValueOnce(reply(200, { ...target, receipt: null }));
    if (failure === "network") fetchMock.mockRejectedValueOnce(new TypeError("interrupted"));
    else fetchMock.mockResolvedValueOnce(failure === "503" ? reply(503, {}) : new Response("{"));
    fetchMock.mockResolvedValueOnce(reply(200, { ...target, receipt: null }));
    expect((await exportVersion("v1", "copy", actor)).ok).toBe(false);
    const key = JSON.parse(fetchMock.mock.calls[1][1].body).idempotency_key;
    fetchMock.mockResolvedValueOnce(reply(200, {
      ...target, deliveryId: receipt.deliveryId, counted: false, receiptCounted: true, usage: receipt.usage,
    }));
    expect(await exportVersion("v1", "copy", actor)).toMatchObject({ ok: true, data: { deliveryId: receipt.deliveryId, counted: false, receiptCounted: true } });
    expect(JSON.parse(String(lastCall().init.body)).idempotency_key).toBe(key);
    window.sessionStorage.clear();
    fetchMock.mockResolvedValueOnce(reply(200, { ...target, receipt }));
    expect(await exportVersion("v1", "copy", actor)).toEqual({ ok: true, data: { ...receipt, needsGesture: true } });
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "POST", "GET", "POST", "GET"]);
    expect(new Headers(lastCall().init.headers).has("x-sme-export-key")).toBe(false);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init.headers).get("x-sme-expected-actor")).toBe(actor.userId);
      expect(new Headers(init.headers).get("x-sme-expected-workspace")).toBe(actor.workspaceId);
    }
  });

  it("QA20 retains an unresolved key and accepts only an explicit pending usage response", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { ...target, receipt: null }))
      .mockResolvedValueOnce(reply(503, {}))
      .mockResolvedValueOnce(reply(503, {}));
    expect((await exportVersion("v1", "copy", actor)).ok).toBe(false);
    const key = JSON.parse(fetchMock.mock.calls[1][1].body).idempotency_key;
    const pending = { ...target, ...receipt, usage: null, usagePending: true };
    fetchMock.mockResolvedValueOnce(reply(200, pending));
    expect(await exportVersion("v1", "copy", actor)).toEqual({ ok: true, data: pending });
    expect(JSON.parse(String(lastCall().init.body)).idempotency_key).toBe(key);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([
    { ...target, versionId: "v2", receipt }, { ...target, mode: "export", receipt },
    { ...target, receipt: { ...receipt, usage: null } }, { ...target },
  ])("QA23 never posts from a stale or incomplete projection", async projection => {
    fetchMock.mockResolvedValueOnce(reply(200, projection));
    expect((await exportVersion("v1", "copy", actor)).ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastCall().init.method).toBe("GET");
  });

  it("QA23 isolates intent keys, clears only export storage and does not reconcile a refusal", async () => {
    window.sessionStorage.setItem("unrelated", "saved");
    const key = idempotencyKeyFor("v9", "copy", actor);
    expect(idempotencyKeyFor("v9", "copy", { ...actor, userId: "other" })).not.toBe(key);
    expect(idempotencyKeyFor("v9", "copy", { ...actor, workspaceId: "other" })).not.toBe(key);
    fetchMock.mockResolvedValueOnce(reply(200, { ...target, receipt: null }))
      .mockResolvedValueOnce(reply(409, { error: "not_approved" }));
    expect(await exportVersion("v1", "copy", actor)).toMatchObject({ ok: false, status: 409 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(lastCall().init.method).toBe("POST");
    clearExportIntents();
    expect(Object.keys(window.sessionStorage)).toEqual(["unrelated"]);
    expect(idempotencyKeyFor("v9", "copy", actor)).not.toBe(key);
  });

  it.each([
    ["truncated JSON", "{"],
    ["empty body", ""],
    ["missing receipt", "{}"],
    ["missing usage", JSON.stringify({ deliveryId: "d1", counted: true })],
    ["wrong count type", JSON.stringify({ deliveryId: "d1", counted: true, usage: { period: "2026-09", approved_deliveries: "1", allowance: 3 } })],
    ["negative allowance", JSON.stringify({ deliveryId: "d1", counted: true, usage: { period: "2026-09", approved_deliveries: 1, allowance: -1 } })],
  ])("keeps the same operation key after an unreadable export success (%s)", async (_, body) => {
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }));
    expect(await exportVersion("v1", "copy")).toMatchObject({ ok: false, error: "invalid_receipt" });
    const key = JSON.parse(String(lastCall().init.body)).idempotency_key;
    const receipt = { deliveryId: "d1", counted: false, usage: { period: "2026-09", approved_deliveries: 1, allowance: null } };
    fetchMock.mockResolvedValueOnce(reply(200, receipt));
    expect(await exportVersion("v1", "copy")).toEqual({ ok: true, data: receipt });
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ mode: "copy", idempotency_key: key });
  });

  it("mints base64url keys of the contract length", () => {
    const key = mintIdempotencyKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(mintIdempotencyKey()).not.toBe(key);
  });

  it("re-uses the same key for (versionId, mode) across calls, persisted in sessionStorage", async () => {
    fetchMock.mockResolvedValue(reply(200, { deliveryId: "d1", counted: true, usage: { period: "2026-09", approved_deliveries: 1, allowance: 3 } }));
    await exportVersion("v1", "export");
    const first = JSON.parse(String(lastCall().init.body)) as { mode: string; idempotency_key: string };
    expect(first.mode).toBe("export");
    expect(first.idempotency_key).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(window.sessionStorage.getItem("sme.export-key.v1.export")).toBe(first.idempotency_key);

    fetchMock.mockResolvedValue(reply(200, { deliveryId: "d1", counted: false, usage: { period: "2026-09", approved_deliveries: 1, allowance: 3 } }));
    await exportVersion("v1", "export");
    const second = JSON.parse(String(lastCall().init.body)) as { idempotency_key: string };
    expect(second.idempotency_key).toBe(first.idempotency_key);

    // A different mode or version gets its own key.
    expect(idempotencyKeyFor("v1", "copy")).not.toBe(first.idempotency_key);
    expect(idempotencyKeyFor("v2", "export")).not.toBe(first.idempotency_key);

    forgetIdempotencyKey("v1", "export");
    expect(idempotencyKeyFor("v1", "export")).not.toBe(first.idempotency_key);
  });

  it("falls back to memory when sessionStorage is unavailable", () => {
    const original = window.sessionStorage;
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
    try {
      const a = idempotencyKeyFor("v7", "copy");
      expect(idempotencyKeyFor("v7", "copy")).toBe(a);
      expect(a).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    } finally {
      Object.defineProperty(window, "sessionStorage", { configurable: true, value: original });
      forgetIdempotencyKey("v7", "copy");
    }
  });
});

describe("phase 6 helpers", () => {
  it("returns the queued job to the progress page without starting a second processor", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { jobId: "job-2" }));
    const result = await rescanLocation("ws", "loc-1", { policyVersion: "2026-07-28" });
    expect(result).toEqual({ ok: true, data: { jobId: "job-2" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [first] = fetchMock.mock.calls as Array<[string, RequestInit]>;
    expect(first[0]).toBe("/api/workspaces/ws/rescan");
    // The rescan carries the consent the owner gave in the confirm dialog. The
    // route parses and version-checks it; enqueueRescan no longer invents one.
    expect(JSON.parse(String(first[1].body))).toEqual({
      locationId: "loc-1",
      public_evidence_consent: true,
      consent_policy_version: "2026-07-28",
    });
  });

  it("rescans: surfaces the tier gate without calling the process route", async () => {
    fetchMock.mockResolvedValueOnce(reply(403, { error: "tier_required" }));
    expect(await rescanLocation("ws", "loc-1", { policyVersion: "2026-07-28" })).toEqual({ ok: false, status: 403, error: "tier_required" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("patches notification preferences with the route's camelCase body", async () => {
    fetchMock.mockResolvedValue(reply(200, { ok: true }));
    await saveNotificationPreferences("ws", { notifyRescanComplete: true, notifyMonthlyDigest: false });
    expect(lastCall().url).toBe("/api/workspaces/ws/notification-preferences");
    expect(lastCall().init.method).toBe("PATCH");
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ notifyRescanComplete: true, notifyMonthlyDigest: false });
  });

  it("invites, updates and removes members on the contract paths", async () => {
    fetchMock.mockResolvedValue(reply(201, { memberId: "m1" }));
    expect(await inviteMember("ws", { email: "may@example.com", role: "manager", locale: "zh-HK" })).toEqual({ ok: true, data: { memberId: "m1" } });
    expect(lastCall().url).toBe("/api/workspaces/ws/members");
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ email: "may@example.com", role: "manager", locale: "zh-HK" });

    fetchMock.mockResolvedValue(reply(200, { ok: true }));
    await updateMember("ws", "m1", { location_scope: ["loc-1"] });
    expect(lastCall().url).toBe("/api/workspaces/ws/members/m1");
    expect(lastCall().init.method).toBe("PATCH");
    expect(JSON.parse(String(lastCall().init.body))).toEqual({ location_scope: ["loc-1"] });

    await removeMember("ws", "m1");
    expect(lastCall().url).toBe("/api/workspaces/ws/members?memberId=m1");
    expect(lastCall().init.method).toBe("DELETE");

    fetchMock.mockResolvedValue(reply(409, { error: "already invited" }));
    expect(await inviteMember("ws", { email: "may@example.com", role: "viewer" })).toEqual({ ok: false, status: 409, error: "already invited" });
  });

  it("PUTs the brand profile and POSTs the Instagram handle", async () => {
    fetchMock.mockResolvedValue(reply(200, { ok: true }));
    const brand = { voice: "warm", approved_claims: ["20 seats"], prohibited_terms: ["best"], languages: ["zh-HK", "en"], facts: { seats: "20" } };
    await saveBrand("ws", brand);
    expect(lastCall().url).toBe("/api/workspaces/ws/brand");
    expect(lastCall().init.method).toBe("PUT");
    expect(JSON.parse(String(lastCall().init.body))).toEqual(brand);

    const input = { locationId: "branch", expectedRevision: 0, handle: "@KamManHouse", locale: "zh-HK" } as const;
    fetchMock.mockResolvedValue(reply(200, { ok: true, handle: "kammanhouse", revision: 1 }));
    expect(await confirmInstagramHandle("ws", input)).toEqual({ ok: true, data: { ok: true, handle: "kammanhouse", revision: 1 } });
    expect(lastCall().url).toBe("/api/workspaces/ws/instagram-handle");
    expect(JSON.parse(String(lastCall().init.body))).toEqual(input);
  });

  it("QA28 submits a deliberate clear and refuses a malformed acknowledgement", async () => {
    const input = { locationId: "branch", expectedRevision: 1, handle: null, locale: "en" } as const;
    fetchMock.mockResolvedValueOnce(reply(200, { ok: true, handle: null, revision: 2 }));
    expect(await confirmInstagramHandle("ws", input)).toEqual({ ok: true, data: { ok: true, handle: null, revision: 2 } });
    expect(JSON.parse(String(lastCall().init.body))).toEqual(input);
    fetchMock.mockResolvedValueOnce(reply(200, { ok: true, handle: "stale" }));
    expect(await confirmInstagramHandle("ws", input)).toMatchObject({ ok: false, error: "invalid_response" });
  });
});

describe("work pack helpers (P4.2)", () => {
  it("startPack posts an explicit location_id, null for a workspace-wide pack", async () => {
    fetchMock.mockResolvedValue(reply(201, { pack: { pack: { id: "p1" } }, created: true }));
    const started = await startPack("ws 1", "11111111-1111-4111-8111-111111111111");
    expect(started.ok).toBe(true);
    let call = lastCall();
    expect(call.url).toBe("/api/workspaces/ws%201/packs");
    expect(call.init.method).toBe("POST");
    expect(JSON.parse(String(call.init.body))).toEqual({ location_id: "11111111-1111-4111-8111-111111111111" });
    await startPack("ws-1", null);
    call = lastCall();
    expect(JSON.parse(String(call.init.body))).toEqual({ location_id: null });
  });

  it("startPack maps a refusal to the server's code", async () => {
    fetchMock.mockResolvedValue(reply(403, { error: "forbidden" }));
    expect(await startPack("ws-1", null)).toEqual({ ok: false, status: 403, error: "forbidden" });
  });

  it("getOpenPack reads the open pack for a location, or location=none", async () => {
    fetchMock.mockResolvedValue(reply(200, { pack: null }));
    expect(await getOpenPack("ws-1", "loc-1")).toEqual({ ok: true, data: { pack: null } });
    expect(lastCall().url).toBe("/api/workspaces/ws-1/packs?location=loc-1");
    expect(lastCall().init.method).toBe("GET");
    await getOpenPack("ws-1", null);
    expect(lastCall().url).toBe("/api/workspaces/ws-1/packs?location=none");
  });
});
