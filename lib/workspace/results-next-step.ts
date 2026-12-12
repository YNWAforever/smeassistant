import type { WorkspaceRole } from "./authorize-workspace";
import type { ModuleStateKey, ModuleStates } from "./module-states";

/**
 * Owner-journey QA F-06 / F-07: Results was a dead end ("scan again later",
 * no button, coverage unexplained) and Today's next step rested on an
 * eight-week-old scan without saying so. This turns the latest scan into the
 * owner's next step: how old it is, what could not be checked and how to fix
 * each gap, and which way to scan again this owner has.
 *
 * Pure and derived; nothing here is stored. The rescan gate itself stays on
 * the server (canRescan / the rescan route); this only picks the honest
 * message for someone who cannot press the button.
 */

/** A scan older than this is called out as possibly out of date. */
export const STALE_SCAN_DAYS = 30;

export type SourceFix = "add_instagram" | "connect_google" | "google_connected" | "add_website" | "next_scan";
export interface SourceGap { source: ModuleStateKey; fix: SourceFix }
export type RescanPath = "button" | "upgrade" | "ask_owner";

export interface ResultsNextStep {
  observedAt: string;
  ageDays: number;
  stale: boolean;
  gaps: SourceGap[];
  rescan: RescanPath;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function scanAgeDays(observedAt: string, now: Date): number {
  const observed = Date.parse(observedAt);
  if (!Number.isFinite(observed)) return 0;
  return Math.max(0, Math.floor((now.getTime() - observed) / DAY_MS));
}

/**
 * Sources this scan did not measure, each with the one thing that would let
 * the next scan measure it. "pending" is a scan still running, not a gap.
 */
export function sourceGaps(states: ModuleStates, googleConnected = false): SourceGap[] {
  const gaps: SourceGap[] = [];
  const missing = (key: ModuleStateKey) => states[key].status !== "measured" && states[key].status !== "pending";
  // A shop that connected Google after this scan must not be told to connect
  // it again (production re-check, 2026-12-12): the next scan reads it.
  if (missing("google_business")) gaps.push({ source: "google_business", fix: googleConnected ? "google_connected" : "connect_google" });
  if (missing("instagram")) gaps.push({ source: "instagram", fix: states.instagram.limitationCode === "IG_HANDLE_NOT_PROVIDED" ? "add_instagram" : "next_scan" });
  // `unsupported` means no website was given; `unavailable` means it could not be reached.
  if (missing("website")) gaps.push({ source: "website", fix: states.website.status === "unsupported" ? "add_website" : "next_scan" });
  if (missing("search_ai")) gaps.push({ source: "search_ai", fix: "next_scan" });
  return gaps;
}

export function rescanPath(input: { canRescanHere: boolean; tier: "lite" | "paid"; role: WorkspaceRole }): RescanPath {
  if (input.canRescanHere) return "button";
  // Only the owner can change the plan; everyone else is pointed at them.
  return input.tier !== "paid" && input.role === "owner" ? "upgrade" : "ask_owner";
}

export function resultsNextStep(input: {
  observedAt: string;
  moduleStates: ModuleStates;
  now: Date;
  canRescanHere: boolean;
  tier: "lite" | "paid";
  role: WorkspaceRole;
  /** Google Business Profile connection is active now (not at scan time). */
  googleConnected?: boolean;
}): ResultsNextStep {
  const ageDays = scanAgeDays(input.observedAt, input.now);
  return {
    observedAt: input.observedAt,
    ageDays,
    stale: ageDays > STALE_SCAN_DAYS,
    gaps: sourceGaps(input.moduleStates, input.googleConnected ?? false),
    rescan: rescanPath(input),
  };
}

/** "3 days" / "8 weeks" / "4 months": coarse on purpose; the exact date is shown beside it. */
export function ageUnit(ageDays: number): { unit: "days" | "weeks" | "months"; n: number } {
  if (ageDays < 14) return { unit: "days", n: ageDays };
  if (ageDays < 60) return { unit: "weeks", n: Math.floor(ageDays / 7) };
  return { unit: "months", n: Math.floor(ageDays / 30) };
}
