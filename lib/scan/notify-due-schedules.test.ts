import { beforeEach, describe, expect, it, vi } from "vitest";

const { dueSchedules, pendingOccurrences, query } = vi.hoisted(() => ({
  dueSchedules: vi.fn(),
  pendingOccurrences: vi.fn(),
  query: vi.fn(),
}));
vi.mock("@/lib/repositories/scheduler", () => ({ schedulerRepository: () => ({ dueSchedules, pendingOccurrences, claimableJobIds: vi.fn() }) }));
vi.mock("@/lib/db/transaction", () => ({ withTransaction: (run: (client: unknown) => Promise<unknown>) => run({ query }) }));

import { notifyDueSchedules } from "./notify-due-schedules";

const NOW = "2026-09-13T00:00:00.000Z";
const schedule = {
  id: "sched-1", workspaceId: "ws-1", anniversaryDay: 15, tier: "paid", notifyMonthlyDigest: true,
  scheduledAt: "2026-09-01T00:00:00Z", calendar: "legacy_utc", locationId: "loc-1", placeId: "place-1",
};
const scope = { tier: "paid", slug: "shop", cadence: "monthly", location_valid: true, place_valid: true, reminders_consistent: true };

function client(options: {
  facts?: unknown;
  occurrence?: { id: string; outcome: string; workspace_id: string; location_id: string };
  recipients?: string[];
  notification?: () => Promise<unknown>;
  existingNotification?: unknown;
} = {}) {
  query.mockImplementation(async (text: unknown) => {
    const sql = String(text);
    if (sql.includes("reminders_consistent")) return { rows: options.facts === undefined ? [scope] : [options.facts] };
    if (sql.includes("INSERT INTO reminder_occurrences")) {
      return { rows: [options.occurrence ?? { id: "occ-1", outcome: "pending", workspace_id: "ws-1", location_id: "loc-1" }], rowCount: 1 };
    }
    if (sql.includes("SELECT DISTINCT r.user_id")) return { rows: (options.recipients ?? ["user-1"]).map(user_id => ({ user_id })) };
    if (sql.includes("INSERT INTO workspace_notifications")) {
      return options.notification ? options.notification() : { rows: [{ id: "notice-1" }], rowCount: 1 };
    }
    if (sql.includes("SELECT workspace_id,user_id,kind FROM workspace_notifications")) return { rows: options.existingNotification ? [options.existingNotification] : [] };
    return { rows: [], rowCount: 0 };
  });
}

function calls(fragment: string) {
  return query.mock.calls.filter(([sql]) => String(sql).includes(fragment));
}

beforeEach(() => {
  vi.clearAllMocks();
  query.mockReset();
  query.mockResolvedValue({ rows: [], rowCount: 0 });
  dueSchedules.mockResolvedValue([]);
  pendingOccurrences.mockResolvedValue([]);
});

describe("notifyDueSchedules", () => {
  it("returns zero counts when nothing is due and asks for a bounded page", async () => {
    expect(await notifyDueSchedules(NOW)).toEqual({ due: 0, notified: 0, skipped: 0, failed: 0, duplicate: 0, deferred: false });
    expect(dueSchedules).toHaveBeenCalledWith(NOW, 20);
    expect(pendingOccurrences).toHaveBeenCalledWith(20, []);
  });

  it("pauses an unresolved legacy schedule instead of selecting it forever", async () => {
    dueSchedules.mockResolvedValueOnce([{ ...schedule, workspaceId: null, locationId: null }]).mockResolvedValue([]);
    expect(await notifyDueSchedules(NOW)).toEqual({ due: 1, notified: 0, skipped: 1, failed: 0, duplicate: 0, deferred: false });
    const paused = calls("SET cadence='paused'");
    expect(paused).toHaveLength(1);
    expect(paused[0]![1]).toEqual(["sched-1", null]);
    expect(calls("INSERT INTO reminder_occurrences")).toHaveLength(0);
    expect(await notifyDueSchedules(NOW)).toMatchObject({ due: 0, notified: 0 });
    expect(calls("SET cadence='paused'")).toHaveLength(1);
  });

  it("pauses a legacy schedule whose current location/place/reminder scope is inconsistent", async () => {
    dueSchedules.mockResolvedValueOnce([schedule]);
    client({ facts: { ...scope, place_valid: false } });
    expect(await notifyDueSchedules(NOW)).toMatchObject({ due: 1, skipped: 1, notified: 0, failed: 0 });
    expect(calls("SET cadence='paused'")).toHaveLength(1);
    expect(calls("INSERT INTO reminder_occurrences")).toHaveLength(0);
  });

  it("skips a paid-to-lite workspace while advancing its original due instant", async () => {
    dueSchedules.mockResolvedValueOnce([schedule]);
    client({ facts: { ...scope, tier: "lite" } });
    expect(await notifyDueSchedules(NOW)).toMatchObject({ due: 1, skipped: 1, notified: 0, failed: 0 });
    expect(calls("UPDATE scan_schedules SET next_run_at")).toHaveLength(1);
    expect(calls("SELECT DISTINCT r.user_id")).toHaveLength(0);
    expect(calls("INSERT INTO workspace_notifications")).toHaveLength(0);
    expect(calls("UPDATE reminder_occurrences SET outcome")[0]?.[1]).toEqual(["occ-1", "skipped", null]);
  });

  it("records a zero-recipient occurrence as skipped without inserting a notice", async () => {
    dueSchedules.mockResolvedValueOnce([schedule]);
    client({ recipients: [] });
    expect(await notifyDueSchedules(NOW)).toMatchObject({ due: 1, skipped: 1, notified: 0, failed: 0 });
    expect(calls("INSERT INTO workspace_notifications")).toHaveLength(0);
    expect(calls("UPDATE reminder_occurrences SET outcome")[0]?.[1]?.[1]).toBe("skipped");
  });

  it("treats a deterministic existing notification as already delivered, not skipped", async () => {
    dueSchedules.mockResolvedValueOnce([schedule]);
    client({
      notification: async () => ({ rows: [], rowCount: 0 }),
      existingNotification: { workspace_id: "ws-1", user_id: "user-1", kind: "schedule.due" },
    });
    expect(await notifyDueSchedules(NOW)).toMatchObject({ due: 1, notified: 0, skipped: 0, failed: 0, duplicate: 1 });
    expect(calls("UPDATE reminder_occurrences SET outcome")[0]?.[1]).toEqual(["occ-1", "delivered", null]);
    expect(calls("INSERT INTO reminder_recipient_results")[0]?.[1]?.[2]).toBe("duplicate");
  });

  it("persists a transient insert failure for the next tick, without retrying inside the same tick", async () => {
    let attempts = 0;
    dueSchedules.mockResolvedValueOnce([schedule]).mockResolvedValue([]);
    pendingOccurrences.mockImplementation(async (_limit: number, exclude: string[] = []) =>
      exclude.includes("occ-1") ? [] : [{ id: "occ-1", scheduleId: "sched-1", scheduledAt: schedule.scheduledAt, workspaceId: "ws-1", locationId: "loc-1" }],
    );
    client({
      notification: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("fixture_private_detail");
        return { rows: [{ id: "notice-1" }], rowCount: 1 };
      },
    });
    expect(await notifyDueSchedules(NOW)).toMatchObject({ due: 1, notified: 0, failed: 1, skipped: 0, duplicate: 0 });
    expect(pendingOccurrences).toHaveBeenLastCalledWith(20, ["occ-1"]);
    expect(calls("UPDATE reminder_occurrences SET outcome")[0]?.[1]).toEqual(["occ-1", "failed", "notification_failed"]);
    expect(query.mock.calls.filter(([sql]) => String(sql) === "SAVEPOINT reminder_delivery")).toHaveLength(1);
    expect(query.mock.calls.filter(([sql]) => String(sql) === "ROLLBACK TO SAVEPOINT reminder_delivery")).toHaveLength(1);
    expect(calls("INSERT INTO workspace_notifications")).toHaveLength(1);
    expect(await notifyDueSchedules(NOW)).toMatchObject({ due: 0, notified: 1, failed: 0, skipped: 0 });
    expect(attempts).toBe(2);
    expect(calls("INSERT INTO workspace_notifications")).toHaveLength(2);
  });

  it("rechecks revoked recipients on retry and settles the failed occurrence as skipped", async () => {
    let recipients = ["user-1"];
    dueSchedules.mockResolvedValueOnce([schedule]).mockResolvedValue([]);
    pendingOccurrences.mockImplementation(async (_limit: number, exclude: string[] = []) =>
      exclude.includes("occ-1") ? [] : [{ id: "occ-1", scheduleId: "sched-1", scheduledAt: schedule.scheduledAt, workspaceId: "ws-1", locationId: "loc-1" }],
    );
    let inserts = 0;
    query.mockImplementation(async (text: unknown) => {
      const sql = String(text);
      if (sql.includes("reminders_consistent")) return { rows: [scope] };
      if (sql.includes("INSERT INTO reminder_occurrences")) return { rows: [{ id: "occ-1", outcome: "pending", workspace_id: "ws-1", location_id: "loc-1" }], rowCount: 1 };
      if (sql.includes("SELECT DISTINCT r.user_id")) return { rows: recipients.map(user_id => ({ user_id })) };
      if (sql.includes("INSERT INTO workspace_notifications")) {
        inserts += 1;
        throw new Error("fixture_transient");
      }
      return { rows: [], rowCount: 0 };
    });
    expect(await notifyDueSchedules(NOW)).toMatchObject({ due: 1, failed: 1, notified: 0 });
    recipients = [];
    expect(await notifyDueSchedules(NOW)).toMatchObject({ due: 0, failed: 0, skipped: 1, notified: 0 });
    expect(inserts).toBe(1);
    expect(calls("UPDATE reminder_occurrences SET outcome").at(-1)?.[1]).toEqual(["occ-1", "skipped", null]);
  });

  it("does not leak raw database errors or names in the summary", async () => {
    dueSchedules.mockResolvedValueOnce([schedule]);
    client({ notification: async () => { throw new Error("sensitive merchant detail"); } });
    const result = await notifyDueSchedules(NOW);
    expect(JSON.stringify(result)).not.toMatch(/sensitive|merchant|fixture/);
  });
});
