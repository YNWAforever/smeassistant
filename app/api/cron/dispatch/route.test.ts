import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  notifyDueSchedules,
  claimableJobIds,
  reconcileWorkspaceScans,
  getPool,
  waitUntilMock,
  fetchMock,
  runWebsiteVerification,
  closeExhausted,
  deliverMail,
  mailOutboxRepositoryMock,
  createMailTransportMock,
  jobDispatchState,
} = vi.hoisted(() => ({
  notifyDueSchedules: vi.fn(),
  claimableJobIds: vi.fn(),
  reconcileWorkspaceScans: vi.fn(),
  getPool: vi.fn(() => ({})),
  waitUntilMock: vi.fn(),
  fetchMock: vi.fn(),
  runWebsiteVerification: vi.fn(),
  closeExhausted: vi.fn(),
  deliverMail: vi.fn(),
  mailOutboxRepositoryMock: vi.fn(() => ({})),
  createMailTransportMock: vi.fn(() => ({})),
  jobDispatchState: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ getPool }));
vi.mock("@/lib/scan/notify-due-schedules", () => ({ notifyDueSchedules }));
vi.mock("@/lib/repositories/scheduler", () => ({ schedulerRepository: () => ({ claimableJobIds, jobDispatchState }) }));
vi.mock("@/lib/workspace/completion", () => ({ reconcileWorkspaceScans }));
vi.mock("@vercel/functions", () => ({ waitUntil: waitUntilMock }));
vi.mock("@/lib/verify/website-sweep", () => ({ runWebsiteVerification }));
vi.mock("@/lib/repositories/verification", () => ({ verificationRepository: () => ({}) }));
vi.mock("@/lib/repositories/applications", () => ({ applicationRepository: () => ({}) }));
vi.mock("@/lib/workspace/applications", () => ({ recordApplication: vi.fn() }));
vi.mock("@/lib/workspace/audit", () => ({ recordNeonEvent: vi.fn() }));
vi.mock("@/lib/repositories/dead-letter", () => ({ deadLetterRepository: () => ({ closeExhausted }) }));
vi.mock("@/lib/mail/deliver", () => ({ deliverMail }));
vi.mock("@/lib/repositories/mail-outbox", () => ({ mailOutboxRepository: mailOutboxRepositoryMock }));
vi.mock("@/lib/mail/transport", () => ({ createMailTransport: createMailTransportMock }));

import { GET, POST } from "./route";

const SECRET = "a".repeat(32);
const DEFAULT_MAIL_SUMMARY = { sent: 0, retried: 0, held: 0, dead: 0, expired: 0, paused: false, deferred: false };
const DEFAULT_VERIFIED = { locationsChecked: 0, actionsConsidered: 0, actionsVerified: 0, actionsFailed: 0 };
const EMPTY_RECLAIM = {
  transport: { completed: 0, deferred: 0, unknown: 0, configuration: 0 },
  persisted: { completed: 0, failed: 0, leased: 0, claimable: 0, exhausted: 0, missing: 0, unknown: 0 },
};
const DONE_STATE = { status: "done", attemptCount: 1, claimable: false, deadLettered: false };
const CLAIMABLE_STATE = { status: "queued", attemptCount: 0, claimable: true, deadLettered: false };
const LEASED_STATE = { status: "collecting", attemptCount: 1, claimable: false, deadLettered: false };

function summary(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    notified: { due: 0, notified: 0, skipped: 0, failed: 0, duplicate: 0, deferred: false },
    reclaimCandidates: 0,
    reclaim: EMPTY_RECLAIM,
    autoClosed: 0,
    reconciled: {},
    verified: DEFAULT_VERIFIED,
    mail: DEFAULT_MAIL_SUMMARY,
    ...overrides,
  };
}

function request(token = SECRET, method: "GET" | "POST" = "POST") {
  return new Request("http://localhost/api/cron/dispatch", {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("APP_ORIGIN", "https://app.example.test");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation(async () => new Response("{}"));
  notifyDueSchedules.mockResolvedValue({ due: 0, notified: 0 });
  claimableJobIds.mockResolvedValue([]);
  reconcileWorkspaceScans.mockResolvedValue([]);
  runWebsiteVerification.mockResolvedValue({ locationsChecked: 0, actionsConsidered: 0, actionsVerified: 0, actionsFailed: 0 });
  closeExhausted.mockResolvedValue([]);
  deliverMail.mockResolvedValue(DEFAULT_MAIL_SUMMARY);
  jobDispatchState.mockResolvedValue(DONE_STATE);
});

describe("POST /api/cron/dispatch", () => {
  it("rejects an unauthenticated request before touching anything", async () => {
    const response = await POST(request(""));
    expect(response.status).toBe(401);
    expect(notifyDueSchedules).not.toHaveBeenCalled();
    expect(getPool).not.toHaveBeenCalled();
  });

  it("rejects the wrong secret", async () => {
    const response = await POST(request("b".repeat(32)));
    expect(response.status).toBe(401);
  });

  it("runs all three concerns and summarizes the result, with reconciled broken down by status", async () => {
    notifyDueSchedules.mockResolvedValue({ due: 2, notified: 1 });
    claimableJobIds.mockResolvedValue(["job-1", "job-2"]);
    reconcileWorkspaceScans.mockResolvedValue([{ status: "completed" }, { status: "completed" }, { status: "retry" }]);

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(summary({
      notified: { due: 2, notified: 1, skipped: 0, failed: 0, duplicate: 0, deferred: false },
      reclaimCandidates: 2,
      reclaim: {
        transport: { completed: 2, deferred: 0, unknown: 0, configuration: 0 },
        persisted: { completed: 2, failed: 0, leased: 0, claimable: 0, exhausted: 0, missing: 0, unknown: 0 },
      },
      reconciled: { completed: 2, retry: 1 },
    }));
  });

  it("awaits each cron scan/process response within the shared budget", async () => {
    claimableJobIds.mockResolvedValue(["job-1", "job-2"]);

    await POST(request());

    expect(waitUntilMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.example.test/api/scan/process",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ jobId: "job-1" }) }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.example.test/api/scan/process",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ jobId: "job-2" }) }),
    );
  });

  it("skips dispatching reclaim requests when APP_ORIGIN is not configured, but still reports the candidate count and logs why", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("APP_ORIGIN", "");
    claimableJobIds.mockResolvedValue(["job-1"]);

    const response = await POST(request());

    expect(fetchMock).not.toHaveBeenCalled();
    expect(waitUntilMock).not.toHaveBeenCalled();
    expect((await response.json()).reclaimCandidates).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(
      "[cron/dispatch] reclaim_abandoned_scans failed",
      expect.objectContaining({ category: "cron_dispatch_step_failed", step: "reclaim_abandoned_scans", errorClass: "configuration" }),
    );
    errorSpy.mockRestore();
  });

  it("does not log an APP_ORIGIN warning when there was nothing to reclaim anyway", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("APP_ORIGIN", "");
    claimableJobIds.mockResolvedValue([]);

    await POST(request());

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("still notifies and reconciles when finding claimable jobs throws", async () => {
    notifyDueSchedules.mockResolvedValue({ due: 1, notified: 1 });
    claimableJobIds.mockRejectedValue(new Error("boom"));
    reconcileWorkspaceScans.mockResolvedValue([{ status: "completed" }]);

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(summary({
      ok: false,
      notified: { due: 1, notified: 1, skipped: 0, failed: 0, duplicate: 0, deferred: false },
      reconciled: { completed: 1 },
      failedSteps: ["reclaim_abandoned_scans"],
    }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still reconciles and reclaims when notifying due schedules throws", async () => {
    notifyDueSchedules.mockRejectedValue(new Error("boom"));
    claimableJobIds.mockResolvedValue(["job-1"]);
    reconcileWorkspaceScans.mockResolvedValue([{ status: "retry" }]);

    const response = await POST(request());

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reclaimCandidates).toBe(1);
    expect(body.reconciled).toEqual({ retry: 1 });
  });

  it("still notifies and reclaims when reconciling throws", async () => {
    notifyDueSchedules.mockResolvedValue({ due: 1, notified: 1 });
    reconcileWorkspaceScans.mockRejectedValue(new Error("boom"));

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(summary({
      ok: false,
      notified: { due: 1, notified: 1, skipped: 0, failed: 0, duplicate: 0, deferred: false },
      failedSteps: ["reconcile_stuck_completions"],
    }));
  });

  it("reports what the website verifier checked", async () => {
    runWebsiteVerification.mockResolvedValue({ locationsChecked: 3, actionsConsidered: 4, actionsVerified: 1, actionsFailed: 1 });

    const response = await POST(request());

    expect((await response.json()).verified).toEqual({ locationsChecked: 3, actionsConsidered: 4, actionsVerified: 1, actionsFailed: 1 });
  });

  it("still reports the other three concerns when the verifier throws", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    notifyDueSchedules.mockResolvedValue({ due: 1, notified: 1 });
    claimableJobIds.mockResolvedValue(["job-1"]);
    reconcileWorkspaceScans.mockResolvedValue([{ status: "completed" }]);
    runWebsiteVerification.mockRejectedValue(new Error("boom"));

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(summary({
      ok: false,
      notified: { due: 1, notified: 1, skipped: 0, failed: 0, duplicate: 0, deferred: false },
      reclaimCandidates: 1,
      reclaim: {
        transport: { completed: 1, deferred: 0, unknown: 0, configuration: 0 },
        persisted: { completed: 1, failed: 0, leased: 0, claimable: 0, exhausted: 0, missing: 0, unknown: 0 },
      },
      reconciled: { completed: 1 },
      failedSteps: ["verify_website_actions"],
    }));
    expect(errorSpy).toHaveBeenCalledWith("[cron/dispatch] verify_website_actions failed", expect.objectContaining({ errorClass: "Error" }));
    errorSpy.mockRestore();
  });

  it("closes exhausted scans in batches of 20 and reports how many", async () => {
    closeExhausted.mockResolvedValue(["job-1", "job-2"]);
    const response = await POST(request());
    expect(closeExhausted).toHaveBeenCalledWith(20);
    expect((await response.json()).autoClosed).toBe(2);
  });

  it("keeps the other steps running when the auto-close step fails", async () => {
    closeExhausted.mockRejectedValue(new Error("boom"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    claimableJobIds.mockResolvedValue(["job-9"]);
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect((await response.json()).autoClosed).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reconcileWorkspaceScans).toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith("[cron/dispatch] close_exhausted_scans failed", expect.objectContaining({ category: "cron_dispatch_step_failed", step: "close_exhausted_scans" }));
  });

  it("delivers mail after reconcile, from the same pool and a fresh transport, and includes its summary in the response", async () => {
    const summary = { sent: 2, retried: 1, held: 3, dead: 0, expired: 1, paused: false, deferred: false };
    deliverMail.mockResolvedValue(summary);

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect((await response.json()).mail).toEqual(summary);
    expect(mailOutboxRepositoryMock).toHaveBeenCalledWith(getPool());
    expect(createMailTransportMock).toHaveBeenCalled();
    expect(deliverMail).toHaveBeenCalledWith({ repo: expect.anything(), transport: expect.anything(), budget: expect.objectContaining({ signal: expect.any(AbortSignal), remainingMs: expect.any(Function) }) });
    // Runs after reconcile_stuck_completions, not interleaved with it.
    expect(deliverMail.mock.invocationCallOrder[0]).toBeGreaterThan(reconcileWorkspaceScans.mock.invocationCallOrder[0]);
  });

  it("logs deliver_mail failures without failing the other steps", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    notifyDueSchedules.mockResolvedValue({ due: 1, notified: 1 });
    reconcileWorkspaceScans.mockResolvedValue([{ status: "completed" }]);
    deliverMail.mockRejectedValue(new Error("boom"));

    const response = await POST(request());

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.mail).toBeNull();
    expect(body.reconciled).toEqual({ completed: 1 });
    expect(errorSpy).toHaveBeenCalledWith(
      "[cron/dispatch] deliver_mail failed",
      expect.objectContaining({ category: "cron_dispatch_step_failed", step: "deliver_mail", errorClass: "Error" }),
    );
    errorSpy.mockRestore();
  });
});

// Vercel Cron invokes the registered path with HTTP GET (and the bearer
// secret), so GET must be the very same authorized handler as POST.
describe("GET /api/cron/dispatch (how Vercel Cron calls it)", () => {
  it("runs every step and returns the same summary with the right bearer", async () => {
    notifyDueSchedules.mockResolvedValue({ due: 1, notified: 1 });
    reconcileWorkspaceScans.mockResolvedValue([{ status: "completed" }]);

    const response = await GET(request(SECRET, "GET"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(summary({
      notified: { due: 1, notified: 1, skipped: 0, failed: 0, duplicate: 0, deferred: false },
      reconciled: { completed: 1 },
    }));
    expect(notifyDueSchedules).toHaveBeenCalled();
    expect(claimableJobIds).toHaveBeenCalled();
    expect(closeExhausted).toHaveBeenCalled();
    expect(runWebsiteVerification).toHaveBeenCalled();
    expect(deliverMail).toHaveBeenCalled();
  });

  it.each([
    ["no bearer", ""],
    ["the wrong bearer", "b".repeat(32)],
  ])("refuses %s exactly like POST, before touching anything", async (_label, token) => {
    const viaGet = await GET(request(token, "GET"));
    const viaPost = await POST(request(token, "POST"));

    expect(viaGet.status).toBe(401);
    expect(await viaGet.json()).toEqual(await viaPost.json());
    expect(notifyDueSchedules).not.toHaveBeenCalled();
    expect(getPool).not.toHaveBeenCalled();
    expect(deliverMail).not.toHaveBeenCalled();
  });
});

describe("POST /api/cron/dispatch and a budget refusal", () => {
  it("treats 503 at_capacity from scan/process as skip-and-retry: nothing logged, the job offered again next tick", async () => {
    claimableJobIds.mockResolvedValue(["job-1"]);
    jobDispatchState.mockResolvedValue(CLAIMABLE_STATE);
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: "at_capacity" }), { status: 503 }));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await POST(request());
      await Promise.all(waitUntilMock.mock.calls.map(([pending]) => pending));
      await POST(request());
      await Promise.all(waitUntilMock.mock.calls.map(([pending]) => pending));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});

describe("POST /api/cron/dispatch outcome reporting (QA32)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reports a missing origin as configuration, runs no fetch and queues no new job", async () => {
    vi.stubEnv("APP_ORIGIN", "");
    claimableJobIds.mockResolvedValue(["job-1"]);
    jobDispatchState.mockResolvedValue(CLAIMABLE_STATE);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = await (await POST(request())).json();
    expect(body.ok).toBe(false);
    expect(body.reclaimCandidates).toBe(1);
    expect(body.deferredSteps).toContain("reclaim_configuration");
    expect(body.failedSteps).toEqual(["reclaim_abandoned_scans"]);
    expect(body.reclaim).toEqual({
      transport: { completed: 0, deferred: 0, unknown: 0, configuration: 1 },
      persisted: { completed: 0, failed: 0, leased: 0, claimable: 1, exhausted: 0, missing: 0, unknown: 0 },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(claimableJobIds).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
  });

  it("reports a 503 as deferred and retries only the same claimable job on the next tick", async () => {
    claimableJobIds.mockResolvedValue(["job-1"]);
    jobDispatchState.mockResolvedValue(CLAIMABLE_STATE);
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: "at_capacity" }), { status: 503 }));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const first = await (await POST(request())).json();
    expect(first.deferredSteps).toEqual(["reclaim_dispatch"]);
    expect(first.deferredSteps).not.toContain("reclaim_unknown");
    expect(first.ok).toBe(true);
    expect(first.reclaim).toEqual({
      transport: { completed: 0, deferred: 1, unknown: 0, configuration: 0 },
      persisted: { completed: 0, failed: 0, leased: 0, claimable: 1, exhausted: 0, missing: 0, unknown: 0 },
    });
    expect(error).not.toHaveBeenCalled();
    await POST(request());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      expect(call[1]).toMatchObject({ method: "POST", body: JSON.stringify({ jobId: "job-1" }) });
    }
  });

  it("reports a transport timeout as unknown and never repeats a job held by an active lease", async () => {
    claimableJobIds.mockResolvedValue(["job-1"]);
    jobDispatchState.mockResolvedValue(LEASED_STATE);
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    const body = await (await POST(request())).json();
    expect(body.deferredSteps).toContain("reclaim_unknown");
    expect(body.deferredSteps).not.toContain("reclaim_dispatch");
    expect(body.reclaim.transport.unknown).toBe(1);
    expect(body.reclaim.persisted.leased).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(claimableJobIds).toHaveBeenCalledTimes(1);
    claimableJobIds.mockResolvedValue([]);
    jobDispatchState.mockResolvedValue(DONE_STATE);
    const next = await (await POST(request())).json();
    expect(next.reclaimCandidates).toBe(0);
    expect(next.deferredSteps).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not treat transport success as persisted completion while the original worker holds the lease", async () => {
    claimableJobIds.mockResolvedValue(["job-1"]);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: "already_claimed" })));
    jobDispatchState.mockResolvedValue(LEASED_STATE);
    const body = await (await POST(request())).json();
    expect(body.ok).toBe(true);
    expect(body.deferredSteps).toBeUndefined();
    expect(body.reclaim.transport.completed).toBe(1);
    expect(body.reclaim.persisted.leased).toBe(1);
  });

  it("reports a lost response as transport unknown but completed when persistence proves the original worker finished", async () => {
    claimableJobIds.mockResolvedValue(["job-1"]);
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    jobDispatchState.mockResolvedValue(DONE_STATE);
    const body = await (await POST(request())).json();
    expect(body.deferredSteps).toBeUndefined();
    expect(body.reclaim.transport.unknown).toBe(1);
    expect(body.reclaim.persisted.completed).toBe(1);
  });

  it("keeps an unavailable state read unknown and sanitizes the response summary", async () => {
    claimableJobIds.mockResolvedValue(["job-1"]);
    jobDispatchState.mockRejectedValue(new Error("private SQL detail"));
    notifyDueSchedules.mockResolvedValue({ due: -3, notified: Number.NaN, skipped: "private", failed: 2, duplicate: -1, deferred: false });
    const response = await POST(request());
    const text = await response.text();
    const body = JSON.parse(text);
    expect(body.notified).toEqual({ due: 0, notified: 0, skipped: 0, failed: 2, duplicate: 0, deferred: false });
    expect(body.deferredSteps).toEqual(["reclaim_unknown"]);
    expect(body.reclaim.persisted.unknown).toBe(1);
    expect(text).not.toMatch(/private SQL|private/);
  });
});

describe("POST /api/cron/dispatch and the incident pause", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("skips the reclaim dispatch while scans are paused, but still closes and reconciles", async () => {
    vi.stubEnv("SCANS_PAUSED", "true");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    claimableJobIds.mockResolvedValue(["job-1"]);
    const response = await POST(request());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(claimableJobIds).not.toHaveBeenCalled();
    expect(closeExhausted).toHaveBeenCalled();
    expect(reconcileWorkspaceScans).toHaveBeenCalled();
    expect((await response.json()).reclaimCandidates).toBe(0);
  });
});

describe("dispatch shared 55-second work deadline (T-11)", () => {
  afterEach(() => vi.restoreAllMocks());
  it("preserves completed counts and never starts later DB/provider steps after the shared budget expires", async () => {
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    notifyDueSchedules.mockImplementation(async () => { elapsed = 55_000; return { due: 2, notified: 2 }; });
    const body = await (await POST(request())).json();
    expect(body.notified).toEqual({ due: 2, notified: 2, skipped: 0, failed: 0, duplicate: 0, deferred: false });
    expect(body.deferredSteps).toEqual(["reclaim_abandoned_scans", "close_exhausted_scans", "reconcile_stuck_completions", "verify_website_actions", "deliver_mail"]);
    for (const fn of [claimableJobIds, closeExhausted, reconcileWorkspaceScans, runWebsiteVerification, deliverMail, fetchMock]) expect(fn).not.toHaveBeenCalled();
  });
  it("charges reclaim headers and body against time already spent by earlier steps", async () => {
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    notifyDueSchedules.mockImplementation(async () => { elapsed = 40_000; return { due: 0, notified: 0 }; });
    claimableJobIds.mockResolvedValue(["a", "b", "c"]);
    fetchMock.mockImplementation(async () => {
      elapsed += 5000;
      return { ok: true, status: 200, body: { getReader: () => ({ read: async () => { elapsed += 5000; return { done: true }; } }) } };
    });
    const body = await (await POST(request())).json();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body.deferredSteps).toContain("reclaim_abandoned_scans");
    expect(deliverMail).not.toHaveBeenCalled();
  });
});
