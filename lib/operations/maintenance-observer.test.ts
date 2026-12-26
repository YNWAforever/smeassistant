import { describe, expect, it } from "vitest";
import { evaluateMaintenanceObserver, TICK_INTERVAL_MS, type TickReceipt } from "./maintenance-observer";

const MINUTE = 60_000;
const receipt = (at: number, ok = true): TickReceipt => ({ tickAt: at, observedAt: at, ok });

describe("QA33 simulated maintenance observer (fake clock, no real alerts)", () => {
  it("does not hide three consecutive deferred ticks behind ok transport responses", () => {
    const started = Date.parse("2026-12-25T00:00:00Z");
    const deferred = (offset: number): TickReceipt => ({ ...receipt(started + offset), deferredSteps: ["deliver_mail"] });
    expect(evaluateMaintenanceObserver({ receipts: [deferred(0)], now: started + 20_000 }).status).toBe("warning");
    expect(evaluateMaintenanceObserver({ receipts: [deferred(0), deferred(300_000), deferred(600_000)], now: started + 620_000 }).status)
      .toBe("page");
  });

  it("uses the injected clock and treats invalid observations as unknown rather than healthy", () => {
    const started = Date.parse("2026-12-25T00:00:00Z");
    expect(evaluateMaintenanceObserver({ receipts: [{ ...receipt(started), observedAt: Number.NaN }], now: started }).status).toBe("unknown");
    expect(evaluateMaintenanceObserver({ receipts: [receipt(started)], now: Number.NaN }).status).toBe("unknown");
    expect(evaluateMaintenanceObserver({ receipts: [receipt(started), receipt(started - 300_000)], now: started + 20_000 }).status)
      .toBe("healthy");
  });

  it("reports three healthy five-minute ticks as healthy", () => {
    const started = Date.parse("2026-12-25T00:00:00Z");
    const receipts = [0, 1, 2].map(index => receipt(started + index * TICK_INTERVAL_MS));
    expect(evaluateMaintenanceObserver({ receipts, now: started + 2 * TICK_INTERVAL_MS + 20_000 }))
      .toEqual({ status: "healthy", missedTicks: 0, lastObservedAt: started + 2 * TICK_INTERVAL_MS, stale: false });
  });

  it("warns at two missed ticks, pages at three, and separates a stale observer", () => {
    const started = Date.parse("2026-12-25T00:00:00Z");
    const last = receipt(started);
    expect(evaluateMaintenanceObserver({ receipts: [last], now: started + 11 * MINUTE }).status).toBe("warning");
    expect(evaluateMaintenanceObserver({ receipts: [last], now: started + 11 * MINUTE }).missedTicks).toBe(2);
    expect(evaluateMaintenanceObserver({ receipts: [last], now: started + 16 * MINUTE }))
      .toMatchObject({ status: "page", missedTicks: 3 });
    const staleReceipt = receipt(started);
    expect(evaluateMaintenanceObserver({ receipts: [staleReceipt], now: started + 31 * MINUTE }))
      .toMatchObject({ status: "stale", stale: true });
  });

  it("never calls an empty or failed observer receipt healthy", () => {
    const started = Date.parse("2026-12-25T00:00:00Z");
    expect(evaluateMaintenanceObserver({ receipts: [], now: started }).status).toBe("unknown");
    expect(evaluateMaintenanceObserver({ receipts: [receipt(started, false)], now: started + 20_000 }).status).toBe("page");
    expect(evaluateMaintenanceObserver({
      receipts: [receipt(started)], now: started + 20_000, staleAfterMs: 10_000,
    }).status).toBe("stale");
  });
});
