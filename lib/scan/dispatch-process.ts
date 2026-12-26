import { waitUntil } from "@vercel/functions";
import { requestSignal } from "@/lib/jobs/execution-budget";
import { schedulerRepository, type JobDispatchState } from "@/lib/repositories/scheduler";

/** Cron owns this request through both headers and body under its shared deadline. */
export type DispatchOutcome = "completed" | "deferred" | "unknown" | "configuration";
export type PersistedDispatchOutcome = "completed" | "failed" | "leased" | "claimable" | "exhausted" | "missing" | "unknown";
export interface DispatchAttemptResult {
  transport: DispatchOutcome;
  persisted: PersistedDispatchOutcome;
}

export function persistedOutcomeOf(state: JobDispatchState | null): PersistedDispatchOutcome {
  if (!state) return "missing";
  if (state.status === "done" || state.status === "partial") return "completed";
  if (state.status === "failed") return "failed";
  if (state.deadLettered) return "exhausted";
  if (state.claimable) return "claimable";
  if (state.status === "collecting" || state.status === "scoring" || state.status === "persisting") return "leased";
  return "unknown";
}

export async function dispatchScanProcessWithinBudget(
  jobId: string,
  deps: { inspect?: (jobId: string) => Promise<JobDispatchState | null> } = {},
): Promise<DispatchAttemptResult> {
  const origin = process.env.APP_ORIGIN;
  let transport: DispatchOutcome;
  if (!origin) {
    transport = "configuration";
  } else {
    const request = requestSignal(10_000);
    let status: number | null = null;
    transport = "unknown";
    try {
      const response = await fetch(`${origin}/api/scan/process`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId }), signal: request.signal,
      });
      status = response.status;
      // Consume/discard the body without retaining scan/provider details.
      const reader = response.body?.getReader();
      if (reader) { while (!(await reader.read()).done) { /* bounded by the request signal */ } }
      transport = response.status === 503 ? "deferred" : response.ok ? "completed" : "unknown";
    } catch {
      transport = status === 503 ? "deferred" : "unknown";
    } finally { request.dispose(); }
  }
  let persisted: PersistedDispatchOutcome;
  try {
    const state = await (deps.inspect ?? (id => schedulerRepository().jobDispatchState(id)))(jobId);
    persisted = persistedOutcomeOf(state);
  } catch {
    persisted = "unknown";
  }
  return { transport, persisted };
}

/**
 * Asks the app to process a claimable job, the way the cron reclaim always
 * has: a best-effort POST to /api/scan/process kept alive by waitUntil. Shared
 * by the cron tick and the operator release (P3.5b). Returns whether a
 * dispatch was attempted; false only when APP_ORIGIN is not configured. The
 * process route's own claim is the gate, so a duplicate dispatch is harmless.
 */
export function dispatchScanProcess(jobId: string, onError: (cause: unknown) => void): boolean {
  const origin = process.env.APP_ORIGIN;
  if (!origin) return false;
  waitUntil(
    fetch(`${origin}/api/scan/process`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId }),
    })
      .then(() => undefined)
      .catch(onError),
  );
  return true;
}
