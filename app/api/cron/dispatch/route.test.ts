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
  weeklyOptIns,
  pickWeeklyTask,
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
  weeklyOptIns: vi.fn(),
  pickWeeklyTask: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ getPool }));
vi.mock("@/lib/scan/notify-due-schedules", () => ({ notifyDueSchedules }));
vi.mock("@/lib/repositories/scheduler", () => ({ schedulerRepository: () => ({ claimableJobIds }) }));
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

vi.mock("@/lib/repositories/weekly-tasks", () => ({ weeklyTaskRepository: () => ({ optIns: weeklyOptIns, pickFor: pickWeeklyTask }) }));

import { assertExecutionBudget, currentExecutionBudget } from "@/lib/jobs/execution-budget";
import { GET, POST } from "./route";

const SECRET = "a".repeat(32);
const DEFAULT_MAIL_SUMMARY = { sent: 0, retried: 0, held: 0, dead: 0, expired: 0, paused: false, deferred: false };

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
    expect(await response.json()).toEqual({
      notified: { due: 2, notified: 1 },
      reclaimCandidates: 2,
      autoClosed: 0,
      reconciled: { completed: 2, retry: 1 },
      verified: { locationsChecked: 0, actionsConsidered: 0, actionsVerified: 0, actionsFailed: 0 },
      // The weekly pass is closed by default: no flag means it never looks at a shop.
      weekly: { state: "disabled", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: false },
      mail: DEFAULT_MAIL_SUMMARY,
    });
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
      expect.objectContaining({ message: expect.stringContaining("APP_ORIGIN not configured") }),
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
    expect(await response.json()).toEqual({
      notified: { due: 1, notified: 1 },
      reclaimCandidates: 0,
      autoClosed: 0,
      reconciled: { completed: 1 },
      verified: { locationsChecked: 0, actionsConsidered: 0, actionsVerified: 0, actionsFailed: 0 },
      // The weekly pass is closed by default: no flag means it never looks at a shop.
      weekly: { state: "disabled", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: false },
      mail: DEFAULT_MAIL_SUMMARY,
    });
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
    expect(await response.json()).toEqual({
      notified: { due: 1, notified: 1 },
      reclaimCandidates: 0,
      autoClosed: 0,
      reconciled: {},
      verified: { locationsChecked: 0, actionsConsidered: 0, actionsVerified: 0, actionsFailed: 0 },
      // The weekly pass is closed by default: no flag means it never looks at a shop.
      weekly: { state: "disabled", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: false },
      mail: DEFAULT_MAIL_SUMMARY,
    });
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
    expect(await response.json()).toEqual({
      notified: { due: 1, notified: 1 },
      reclaimCandidates: 1,
      autoClosed: 0,
      reconciled: { completed: 1 },
      verified: { locationsChecked: 0, actionsConsidered: 0, actionsVerified: 0, actionsFailed: 0 },
      // The weekly pass is closed by default: no flag means it never looks at a shop.
      weekly: { state: "disabled", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: false },
      mail: DEFAULT_MAIL_SUMMARY,
    });
    expect(errorSpy).toHaveBeenCalledWith("[cron/dispatch] verify_website_actions failed", expect.objectContaining({ message: "boom" }));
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
      expect.objectContaining({ category: "cron_dispatch_step_failed", step: "deliver_mail", message: "boom" }),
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
    expect(await response.json()).toEqual({
      notified: { due: 1, notified: 1 },
      reclaimCandidates: 0,
      autoClosed: 0,
      reconciled: { completed: 1 },
      verified: { locationsChecked: 0, actionsConsidered: 0, actionsVerified: 0, actionsFailed: 0 },
      // The weekly pass is closed by default: no flag means it never looks at a shop.
      weekly: { state: "disabled", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: false },
      mail: DEFAULT_MAIL_SUMMARY,
    });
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
    expect(body.notified).toEqual({ due: 2, notified: 2 });
    expect(body.deferredSteps).toEqual(["reclaim_abandoned_scans", "close_exhausted_scans", "reconcile_stuck_completions", "verify_website_actions", "enqueue_weekly_tasks", "deliver_mail"]);
    for (const fn of [claimableJobIds, closeExhausted, reconcileWorkspaceScans, runWebsiteVerification, deliverMail, fetchMock]) expect(fn).not.toHaveBeenCalled();
  });
  it("defers a slow weekly lookup and still runs the shared mail sender", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-16T01:05:00.000Z"));
    vi.stubEnv("WEEKLY_TASK_MAIL_ENABLED", "1");
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    notifyDueSchedules.mockImplementation(async () => {
      elapsed = 45_000;
      return { due: 0, notified: 0 };
    });
    weeklyOptIns.mockImplementationOnce(async () => {
      expect(currentExecutionBudget()?.remainingMs()).toBe(5_000);
      return [{ userId: "owner-1", locale: "en" }];
    });
    pickWeeklyTask.mockImplementationOnce(async () => {
      elapsed = 50_000;
      assertExecutionBudget();
      throw new Error("Expected the shorter deadline to expire");
    });
    deliverMail.mockImplementationOnce(async ({ budget }) => {
      expect(budget.remainingMs()).toBe(5_000);
      expect(currentExecutionBudget()).toBe(budget);
      return { ...DEFAULT_MAIL_SUMMARY, sent: 1 };
    });
    try {
      const body = await (await POST(request())).json();
      expect(body.weekly).toEqual({ state: "ran", considered: 1, enqueued: 0, held: 0, failed: 0, deferred: true });
      expect(body.deferredSteps).toEqual(["enqueue_weekly_tasks"]);
      expect(body.mail).toEqual({ ...DEFAULT_MAIL_SUMMARY, sent: 1 });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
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
