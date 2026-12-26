/**
 * Local simulation of the proposed external maintenance observer described in
 * docs/operations/maintenance-activation.md. It only evaluates injected
 * receipts with an injected clock; it never schedules work, sends alerts, or
 * touches a hosted origin.
 */
export const TICK_INTERVAL_MS = 5 * 60_000;
export const DEFAULT_TOLERANCE_MS = 60_000;
export const DEFAULT_STALE_AFTER_MS = 30 * 60_000;

export interface TickReceipt {
  tickAt: number;
  observedAt: number;
  ok: boolean;
  deferredSteps?: string[];
}

export type ObserverStatus = "healthy" | "warning" | "page" | "stale" | "unknown";

export interface ObserverEvaluation {
  status: ObserverStatus;
  missedTicks: number;
  lastObservedAt: number | null;
  stale: boolean;
}

export function evaluateMaintenanceObserver(input: {
  receipts: TickReceipt[];
  now: number;
  intervalMs?: number;
  toleranceMs?: number;
  staleAfterMs?: number;
}): ObserverEvaluation {
  const intervalMs = input.intervalMs ?? TICK_INTERVAL_MS;
  const toleranceMs = input.toleranceMs ?? DEFAULT_TOLERANCE_MS;
  const staleAfterMs = input.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  if (![input.now, intervalMs, toleranceMs, staleAfterMs].every(Number.isFinite) || intervalMs <= 0 || toleranceMs < 0 || staleAfterMs < 0 ||
      input.receipts.some(receipt => !Number.isFinite(receipt.tickAt) || !Number.isFinite(receipt.observedAt))) {
    return { status: "unknown", missedTicks: 0, lastObservedAt: null, stale: false };
  }
  if (!input.receipts.length) {
    return { status: "unknown", missedTicks: 0, lastObservedAt: null, stale: false };
  }
  const sorted = [...input.receipts].sort((a, b) => a.observedAt - b.observedAt);
  const latest = sorted[sorted.length - 1]!;
  const stale = input.now - latest.observedAt > staleAfterMs;
  const overdueMs = input.now - latest.observedAt - intervalMs - toleranceMs;
  const missedTicks = Math.max(0, Math.floor(overdueMs / intervalMs) + 1);
  if (stale) {
    return { status: "stale", missedTicks, lastObservedAt: latest.observedAt, stale: true };
  }
  if (!latest.ok) {
    return { status: "page", missedTicks, lastObservedAt: latest.observedAt, stale: false };
  }
  if (missedTicks >= 3) {
    return { status: "page", missedTicks, lastObservedAt: latest.observedAt, stale: false };
  }
  if (missedTicks >= 2) {
    return { status: "warning", missedTicks, lastObservedAt: latest.observedAt, stale: false };
  }
  let deferredStreak = 0;
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const item = sorted[index]!;
    if (!item.ok || (item.deferredSteps?.length ?? 0) > 0) deferredStreak += 1;
    else break;
  }
  if (deferredStreak >= 3) {
    return { status: "page", missedTicks, lastObservedAt: latest.observedAt, stale: false };
  }
  if (deferredStreak > 0) {
    return { status: "warning", missedTicks, lastObservedAt: latest.observedAt, stale: false };
  }
  return { status: "healthy", missedTicks, lastObservedAt: latest.observedAt, stale: false };
}
