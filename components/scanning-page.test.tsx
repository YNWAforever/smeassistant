// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
// The real module pulls the whole public header (LocaleSelect, navigation hooks).
vi.mock("@/components/product-ui", () => ({
  PublicPageFrame: ({ children }: { children: ReactNode }) => children,
  FactType: ({ type }: { type: string }) => <span data-testid="fact-type">{type}</span>,
  SectionCard: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));

import { copy } from "@/lib/copy";
import { MAX_POLL_DURATION_MS, pollRecordKey } from "@/lib/funnel/scan-progress";
import { getMessages } from "@/lib/i18n";
import { ScanningPage } from "@/components/scanning-page";

/** The state each source row shows (components/visual/scan-progress.tsx). */
const rowStates = () => Array.from(document.querySelectorAll(".k-scan-row")).map((row) => row.getAttribute("data-state"));

const c = copy.en.funnel.scanning;
const JOB = "job-fixture";

type Reply = { ok: boolean; status: number; body?: unknown };
const RUNNING: Reply = { ok: true, status: 200, body: { status: "collecting", shareSlug: null, processingStage: "collecting_ig_gbp", coverage: null, failureCorrelationId: null } };

let statusReplies: Reply[];
let fetchSpy: ReturnType<typeof vi.fn>;

function statusCalls() {
  return fetchSpy.mock.calls.filter((call) => String(call[0]).includes("/api/scan/status")).length;
}

function processCalls() {
  return fetchSpy.mock.calls.filter((call) => String(call[0]).includes("/api/scan/process"));
}

/** Fake timers make Date fake too, which is what advances the polling budget. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  push.mockClear();
  window.localStorage.clear();
  statusReplies = [RUNNING];
  fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("/api/scan/process")) return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
    const reply = statusReplies.length > 1 ? statusReplies.shift()! : statusReplies[0] ?? RUNNING;
    return { ok: reply.ok, status: reply.status, json: async () => reply.body ?? null } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ScanningPage bounded polling", () => {
  it.each([
    ["en", "Awaiting collector result"],
    ["zh-HK", "等候收集結果"],
    ["zh-TW", "等待蒐集結果"],
  ] as const)("never shows measured while waiting for collector outcomes: %s", async (locale, label) => {
    statusReplies = [{ ...RUNNING, body: { ...RUNNING.body as object, processingStage: "collecting_aeo" } }];
    render(<ScanningPage locale={locale} jobId={JOB} />);
    await advance(1000);
    expect(screen.getAllByText(label)).toHaveLength(2);
    expect(rowStates()).not.toContain("measured");
    statusReplies = [{ ...RUNNING, body: { status: "done", shareSlug: "fixture-slug", moduleStates: { google_business: "measured", instagram: "not_provided", search_ai: "unsupported" } } }];
    await advance(3000);
    expect(rowStates().filter((state) => state === "measured")).toHaveLength(1);
    expect(screen.getByText(copy[locale].funnel.scanning.phase.not_provided)).toBeTruthy();
  });

  it("stops polling once the budget is spent and says so without claiming failure", async () => {
    render(<ScanningPage locale="en" jobId={JOB} />);
    await advance(MAX_POLL_DURATION_MS + 60_000);

    expect(screen.getByText(c.stalledTitle)).toBeTruthy();
    // We stopped asking; we did not learn that anything failed.
    expect(screen.queryByText(c.failedTitle)).toBeNull();

    const spent = statusCalls();
    await advance(600_000);
    expect(statusCalls()).toBe(spent);
  });

  it("shows the collectors as unknown rather than failed while stalled", async () => {
    render(<ScanningPage locale="en" jobId={JOB} />);
    await advance(MAX_POLL_DURATION_MS + 60_000);

    expect(screen.getAllByText(c.phase.stalled).length).toBeGreaterThan(0);
    expect(screen.queryByText(c.phase.running)).toBeNull();
    // "pending", never "failed": the real state is unknown.
    expect(rowStates()).not.toContain("failed");
    expect(rowStates().length).toBe(3);
  });

  it("resumes polling on Check again without touching the process endpoint", async () => {
    render(<ScanningPage locale="en" jobId={JOB} />);
    await advance(MAX_POLL_DURATION_MS + 60_000);

    const beforeStatus = statusCalls();
    const beforeProcess = processCalls().length;
    statusReplies = [{ ok: true, status: 200, body: { status: "done", shareSlug: "abc", processingStage: "done", coverage: 1, failureCorrelationId: null } }];
    await act(async () => {
      fireEvent.click(screen.getByText(c.stalledCheck));
    });
    await advance(5_000);

    expect(statusCalls()).toBeGreaterThan(beforeStatus);
    expect(processCalls().length).toBe(beforeProcess);
    expect(screen.queryByText(c.stalledTitle)).toBeNull();
    expect(screen.getByText(c.readyTitle)).toBeTruthy();
    expect(screen.getByRole("link", { name: new RegExp(c.readyButton) }).getAttribute("href")).toBe("/en/r/abc");
  });

  it("asks the server to resume with a single idempotent POST", async () => {
    render(<ScanningPage locale="en" jobId={JOB} />);
    await advance(MAX_POLL_DURATION_MS + 60_000);

    const before = processCalls().length;
    await act(async () => {
      fireEvent.click(screen.getByText(c.stalledResume));
    });

    const posts = processCalls();
    expect(posts.length).toBe(before + 1);
    expect(JSON.parse(String(posts[posts.length - 1][1]?.body))).toEqual({ jobId: JOB });
    // Nothing in the client can create a second job.
    expect(fetchSpy.mock.calls.every((call) => String(call[0]).includes("/api/scan/"))).toBe(true);
  });

  it("resumes the remaining budget after a refresh instead of buying a fresh one", async () => {
    const first = render(<ScanningPage locale="en" jobId={JOB} />);
    await advance(MAX_POLL_DURATION_MS / 2);
    expect(screen.queryByText(c.stalledTitle)).toBeNull();
    first.unmount();

    render(<ScanningPage locale="en" jobId={JOB} />);
    await advance(MAX_POLL_DURATION_MS / 2 + 60_000);

    expect(screen.getByText(c.stalledTitle)).toBeTruthy();
    // The elapsed clock counts from the original visit, not from the remount.
    expect(screen.getByText(/Elapsed 1[0-9]m/)).toBeTruthy();
  });

  it.each(["hk", "tw"] as const)("treats an unknown scan reference as permanent and offers a new scan in %s", async (market) => {
    statusReplies = [{ ok: false, status: 404 }];
    render(<ScanningPage locale="en" jobId={JOB} market={market} />);
    await advance(5_000);

    expect(screen.getByText(c.stalledTitle)).toBeTruthy();
    expect(screen.getByText(new RegExp(c.stalledReason.missing.slice(0, 20)))).toBeTruthy();
    expect(screen.getByRole("link", { name: new RegExp(c.retry) }).getAttribute("href")).toBe(`/en/scan?market=${market}`);
    expect(screen.queryByText(c.stalledResume)).toBeNull();

    const spent = statusCalls();
    await advance(120_000);
    expect(statusCalls()).toBe(spent);
  });

  it("stops immediately when the status endpoint rate-limits this scan", async () => {
    statusReplies = [{ ok: false, status: 429 }];
    render(<ScanningPage locale="en" jobId={JOB} />);
    await advance(5_000);

    expect(screen.getByText(new RegExp(c.stalledReason.rateLimited.slice(0, 20)))).toBeTruthy();
    const spent = statusCalls();
    await advance(120_000);
    expect(statusCalls()).toBe(spent);
  });

  it("rescues a finished scan when a backgrounded tab is reopened", async () => {
    render(<ScanningPage locale="en" jobId={JOB} />);
    await advance(MAX_POLL_DURATION_MS + 60_000);
    expect(screen.getByText(c.stalledTitle)).toBeTruthy();

    const before = statusCalls();
    statusReplies = [{ ok: true, status: 200, body: { status: "partial", shareSlug: "abc", processingStage: "done", coverage: 0.6, failureCorrelationId: null } }];
    await advance(60_000);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await advance(100);

    expect(statusCalls()).toBe(before + 1);
    expect(screen.queryByText(c.stalledTitle)).toBeNull();
    expect(screen.getByText(c.readyTitle)).toBeTruthy();
  });
});

it("keeps the poll record key namespaced per job", () => {
  expect(pollRecordKey(JOB)).toBe(`sme.scan.poll.${JOB}`);
});

describe("ScanningPage at capacity", () => {
  it.each(["en", "zh-HK", "zh-TW"] as const)("says in %s that a refused resume is saved and can be resumed later", async (locale) => {
    const copyFor = copy[locale].funnel.scanning;
    render(<ScanningPage locale={locale} jobId={JOB} />);
    await advance(MAX_POLL_DURATION_MS + 60_000);
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/scan/process")) return { ok: false, status: 503, json: async () => ({ error: "at_capacity" }) } as unknown as Response;
      return { ok: RUNNING.ok, status: RUNNING.status, json: async () => RUNNING.body } as unknown as Response;
    });
    await act(async () => {
      fireEvent.click(screen.getByText(copyFor.stalledResume));
    });
    await advance(0);
    expect(screen.getByText(copyFor.atCapacity)).toBeTruthy();
  });

  it("says nothing about capacity when the resume was accepted", async () => {
    render(<ScanningPage locale="en" jobId={JOB} />);
    await advance(MAX_POLL_DURATION_MS + 60_000);
    await act(async () => {
      fireEvent.click(screen.getByText(c.stalledResume));
    });
    await advance(0);
    expect(screen.queryByText(c.atCapacity)).toBeNull();
  });
});

describe("ScanningPage while scans are paused (P3.5d)", () => {
  it("shows the pause.scans text, and not the at-capacity text, when a resume is refused as paused", async () => {
    render(<ScanningPage locale="en" jobId={JOB} />);
    await advance(MAX_POLL_DURATION_MS + 60_000);
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/scan/process")) return { ok: false, status: 503, json: async () => ({ error: "paused" }) } as unknown as Response;
      return { ok: RUNNING.ok, status: RUNNING.status, json: async () => RUNNING.body } as unknown as Response;
    });
    await act(async () => {
      fireEvent.click(screen.getByText(c.stalledResume));
    });
    await advance(0);
    // The Resume path saved the job before this refusal (it already exists,
    // claimable again once the pause lifts), so it keeps "Your scan is
    // saved" -- never the "nothing was started" copy used where a paused
    // refusal happens before anything is created (P3.5d).
    expect(screen.getByText(getMessages("en").pause.scans)).toBeTruthy();
    expect(screen.queryByText(getMessages("en").pause.scansNotStarted)).toBeNull();
    expect(screen.queryByText(c.atCapacity)).toBeNull();
  });
});

describe("ScanningPage dead-lettered state", () => {
  it.each(["hk", "tw"] as const)("shows the stuck card with a new-scan link in %s, no Resume button, and stops polling", async (market) => {
    statusReplies = [{
      ok: true,
      status: 200,
      body: { status: "collecting", processingStage: "collecting_aeo", shareSlug: null, coverage: null, failureCorrelationId: null, deadLettered: true },
    }];
    render(<ScanningPage locale="en" jobId={JOB} market={market} />);
    await advance(1_000);

    expect(screen.getByText("This scan stopped responding")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Start a new scan/ }).getAttribute("href")).toBe(`/en/scan?market=${market}`);
    expect(screen.queryByText(c.stalledResume)).toBeNull();
    expect(screen.queryByText(c.stalledCheck)).toBeNull();

    const spent = statusCalls();
    await advance(MAX_POLL_DURATION_MS + 60_000);
    expect(statusCalls()).toBe(spent);
  });
});
