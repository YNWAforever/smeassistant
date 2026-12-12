import { describe, expect, it } from "vitest";

import { resultsNextCopy } from "@/lib/copy-results-next";
import type { ModuleStates } from "./module-states";
import { ageUnit, rescanPath, resultsNextStep, scanAgeDays, sourceGaps, STALE_SCAN_DAYS } from "./results-next-step";

const measured = { status: "measured" as const, confidence: "high" as const, limitationCode: null, score: 60 };
const states = (overrides: Partial<ModuleStates> = {}): ModuleStates => ({
  google_business: measured, instagram: measured, search_ai: measured, website: measured, ...overrides,
});
const NOW = new Date("2026-12-11T04:00:00Z");

describe("scan age", () => {
  it("counts whole days and never goes negative", () => {
    expect(scanAgeDays("2026-10-16T02:00:00Z", NOW)).toBe(56);
    expect(scanAgeDays("2026-12-12T00:00:00Z", NOW)).toBe(0);
    expect(scanAgeDays("not a date", NOW)).toBe(0);
  });

  it("flags a scan older than 30 days, as the QA's 8-week-old scan", () => {
    expect(STALE_SCAN_DAYS).toBe(30);
    const base = { moduleStates: states(), now: NOW, canRescanHere: true, tier: "paid" as const, role: "owner" as const };
    expect(resultsNextStep({ ...base, observedAt: "2026-10-16T02:00:00Z" })).toMatchObject({ ageDays: 56, stale: true });
    expect(resultsNextStep({ ...base, observedAt: "2026-11-20T02:00:00Z" })).toMatchObject({ ageDays: 21, stale: false });
  });

  it("speaks in days, then weeks, then months", () => {
    expect(ageUnit(3)).toEqual({ unit: "days", n: 3 });
    expect(ageUnit(56)).toEqual({ unit: "weeks", n: 8 });
    expect(ageUnit(120)).toEqual({ unit: "months", n: 4 });
  });
});

describe("sourceGaps", () => {
  it("lists nothing when every source was measured or is still running", () => {
    expect(sourceGaps(states())).toEqual([]);
    expect(sourceGaps(states({ instagram: { ...measured, status: "pending" } }))).toEqual([]);
  });

  it("gives each unmeasured source the one fix that would let the next scan measure it", () => {
    expect(sourceGaps(states({
      google_business: { ...measured, status: "unavailable" },
      instagram: { ...measured, status: "unsupported", limitationCode: "IG_HANDLE_NOT_PROVIDED" },
      website: { ...measured, status: "unsupported" },
      search_ai: { ...measured, status: "failed" },
    }))).toEqual([
      { source: "google_business", fix: "connect_google" },
      { source: "instagram", fix: "add_instagram" },
      { source: "website", fix: "add_website" },
      { source: "search_ai", fix: "next_scan" },
    ]);
  });

  it("does not ask a shop to connect Google again once it is connected (production re-check, 2026-12-12)", () => {
    const unread = states({ google_business: { ...measured, status: "unavailable" } });
    expect(sourceGaps(unread, true)).toEqual([{ source: "google_business", fix: "google_connected" }]);
    expect(sourceGaps(unread, false)).toEqual([{ source: "google_business", fix: "connect_google" }]);
    expect(resultsNextStep({ observedAt: "2026-10-16T10:49:00Z", moduleStates: unread, now: new Date("2026-12-12T00:00:00Z"),
      canRescanHere: false, tier: "lite", role: "owner", googleConnected: true }).gaps).toEqual([{ source: "google_business", fix: "google_connected" }]);
  });

  it("does not ask the owner to fix what only a retry can (a provider failure, an unreachable site)", () => {
    expect(sourceGaps(states({
      instagram: { ...measured, status: "failed", limitationCode: "IG_PROVIDER_FAILED" },
      website: { ...measured, status: "unavailable" },
    }))).toEqual([
      { source: "instagram", fix: "next_scan" },
      { source: "website", fix: "next_scan" },
    ]);
  });
});

describe("rescanPath", () => {
  it("shows the button only where the server would accept the rescan", () => {
    expect(rescanPath({ canRescanHere: true, tier: "paid", role: "owner" })).toBe("button");
  });
  it("points a Lite owner at the plan and everyone else at the owner", () => {
    expect(rescanPath({ canRescanHere: false, tier: "lite", role: "owner" })).toBe("upgrade");
    expect(rescanPath({ canRescanHere: false, tier: "lite", role: "manager" })).toBe("ask_owner");
    expect(rescanPath({ canRescanHere: false, tier: "paid", role: "viewer" })).toBe("ask_owner");
  });
});

describe("resultsNextCopy", () => {
  it("has the same keys in every locale", () => {
    const shape = (value: unknown): unknown => value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shape(inner)])) : typeof value;
    expect(shape(resultsNextCopy["zh-HK"])).toEqual(shape(resultsNextCopy.en));
    expect(shape(resultsNextCopy["zh-TW"])).toEqual(shape(resultsNextCopy.en));
  });
});
