import { afterEach, describe, expect, it, vi } from "vitest";

const { waitUntil } = vi.hoisted(() => ({ waitUntil: vi.fn() }));
vi.mock("@vercel/functions", () => ({ waitUntil }));

import { dispatchScanProcess, dispatchScanProcessWithinBudget, persistedOutcomeOf } from "./dispatch-process";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("dispatchScanProcessWithinBudget persisted outcome (QA32)", () => {
  const leased = { status: "collecting", attemptCount: 1, claimable: false, deadLettered: false };
  const claimable = { status: "queued", attemptCount: 0, claimable: true, deadLettered: false };

  it("keeps missing origin as configuration without transport work", async () => {
    vi.stubEnv("APP_ORIGIN", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const inspect = vi.fn().mockResolvedValue(claimable);
    expect(await dispatchScanProcessWithinBudget("job-1", { inspect })).toEqual({ transport: "configuration", persisted: "claimable" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(inspect).toHaveBeenCalledWith("job-1");
  });

  it("reports a 503 refusal separately from the current persisted state", async () => {
    vi.stubEnv("APP_ORIGIN", "https://app.example.test");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "at_capacity" }), { status: 503 })));
    expect(await dispatchScanProcessWithinBudget("job-1", { inspect: async () => claimable }))
      .toEqual({ transport: "deferred", persisted: "claimable" });
  });

  it("reports a 10-second transport timeout as unknown but reads the active persisted lease", async () => {
    vi.stubEnv("APP_ORIGIN", "https://app.example.test");
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("fixture_timeout")));
    })));
    const pending = dispatchScanProcessWithinBudget("job-1", { inspect: async () => leased });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual({ transport: "unknown", persisted: "leased" });
  });

  it("never reports transport success as persisted completion while the job remains leased", async () => {
    vi.stubEnv("APP_ORIGIN", "https://app.example.test");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "already_claimed" }))));
    expect(await dispatchScanProcessWithinBudget("job-1", { inspect: async () => leased }))
      .toEqual({ transport: "completed", persisted: "leased" });
  });

  it("distinguishes terminal and dead-lettered work from unknown state after a lost response", async () => {
    vi.stubEnv("APP_ORIGIN", "https://app.example.test");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("timeout")));
    expect(await dispatchScanProcessWithinBudget("job-1", { inspect: async () => ({ ...leased, status: "done" }) }))
      .toEqual({ transport: "unknown", persisted: "completed" });
    expect(await dispatchScanProcessWithinBudget("job-1", { inspect: async () => ({ ...leased, status: "failed" }) }))
      .toEqual({ transport: "unknown", persisted: "failed" });
    expect(await dispatchScanProcessWithinBudget("job-1", { inspect: async () => ({ ...leased, deadLettered: true }) }))
      .toEqual({ transport: "unknown", persisted: "exhausted" });
    expect(await dispatchScanProcessWithinBudget("job-1", { inspect: async () => { throw new Error("private db detail"); } }))
      .toEqual({ transport: "unknown", persisted: "unknown" });
  });

  it("maps persisted rows without trusting transport or inferring zero", () => {
    expect(persistedOutcomeOf(null)).toBe("missing");
    expect(persistedOutcomeOf(claimable)).toBe("claimable");
    expect(persistedOutcomeOf(leased)).toBe("leased");
    expect(persistedOutcomeOf({ status: "partial", attemptCount: 1, claimable: false, deadLettered: false })).toBe("completed");
    expect(persistedOutcomeOf({ status: "queued", attemptCount: 2, claimable: false, deadLettered: false })).toBe("unknown");
  });
});

describe("dispatchScanProcess", () => {
  it("returns false and fetches nothing without APP_ORIGIN", () => {
    vi.stubEnv("APP_ORIGIN", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(dispatchScanProcess("job-1", vi.fn())).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts the job to the process route under waitUntil", async () => {
    vi.stubEnv("APP_ORIGIN", "https://app.example.test");
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    expect(dispatchScanProcess("job-1", vi.fn())).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("https://app.example.test/api/scan/process", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId: "job-1" }),
    });
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });

  it("reports a failed dispatch to the caller instead of throwing", async () => {
    vi.stubEnv("APP_ORIGIN", "https://app.example.test");
    const cause = new Error("down");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));
    const onError = vi.fn();
    dispatchScanProcess("job-1", onError);
    await waitUntil.mock.calls[0][0];
    expect(onError).toHaveBeenCalledWith(cause);
  });
});
