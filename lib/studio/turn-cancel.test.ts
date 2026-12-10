import { EventEmitter } from "node:events";
import type { Pool, PoolClient, QueryResult } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createStudioDeadline } from "./deadline";
import {
  cancellableBudget,
  matchesStudioTurnCancel,
  requestStudioTurnCancel,
  studioTurnCancelChannel,
  studioTurnCancelPayload,
} from "./turn-cancel";
import { STUDIO_TURN_LOCK_NAMESPACE } from "./turn-lock";
import { acquireStudioTurnSession } from "./turn-session";

const TURN_ID = "0b6f3d1e-7c2a-4f5b-9d8e-1a2b3c4d5e6f";
const CONVERSATION_ID = "55555555-5555-4555-8555-555555555555";
const ACTOR_ID = "user-1";

describe("Stop signal shape", () => {
  it("names a per-turn channel from a validated UUID only", () => {
    expect(studioTurnCancelChannel(TURN_ID)).toBe("kinnso_turn_0b6f3d1e7c2a4f5b9d8e1a2b3c4d5e6f");
    expect(studioTurnCancelChannel(TURN_ID.toUpperCase())).toBe(studioTurnCancelChannel(TURN_ID));
    for (const bad of ["", "x; DROP TABLE studio_messages", `${TURN_ID}"`, "not-a-uuid"]) {
      expect(() => studioTurnCancelChannel(bad)).toThrow("studio_turn_id_invalid");
    }
  });

  it("acts only on a payload naming this conversation and the person who asked", () => {
    const target = { conversationId: CONVERSATION_ID, actorId: ACTOR_ID };
    expect(matchesStudioTurnCancel(studioTurnCancelPayload(target), target)).toBe(true);
    expect(matchesStudioTurnCancel(studioTurnCancelPayload({ ...target, actorId: "teammate" }), target)).toBe(false);
    expect(matchesStudioTurnCancel(studioTurnCancelPayload({ ...target, conversationId: "66666666-6666-4666-8666-666666666666" }), target)).toBe(false);
    for (const junk of [undefined, "", "null", "[]", "{", '"text"']) expect(matchesStudioTurnCancel(junk, target)).toBe(false);
  });

  it("ends the work budget at once on Stop but keeps the cleanup reserve for usage", () => {
    const controller = new AbortController();
    const cancel = new AbortController();
    const budget = cancellableBudget({ remainingMs: () => 30_000, signal: controller.signal, cleanupRemainingMs: () => 35_000 }, cancel.signal);
    expect(budget.remainingMs()).toBe(30_000);
    expect(budget.signal.aborted).toBe(false);
    cancel.abort();
    expect(budget.signal.aborted).toBe(true);
    expect(budget.remainingMs()).toBe(0);
    expect(budget.cleanupRemainingMs?.()).toBe(35_000);
    // The original deadline still aborts it too.
    const deadline = new AbortController();
    const other = cancellableBudget({ remainingMs: () => 1, signal: deadline.signal }, new AbortController().signal);
    deadline.abort();
    expect(other.signal.aborted).toBe(true);
  });
});

describe("requestStudioTurnCancel", () => {
  function db(heldFor: number) {
    let polls = 0;
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    return {
      calls,
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        if (sql.includes("pg_locks")) { polls += 1; return { rows: [{ held: polls <= heldFor }] }; }
        return { rows: [{}] };
      }),
    };
  }

  it("notifies the turn's own channel with a parameterised payload, then reports ended once the lock is free", async () => {
    const fake = db(2);
    const status = await requestStudioTurnCancel({ conversationId: CONVERSATION_ID, actorId: ACTOR_ID, turnId: TURN_ID }, { db: fake, sleep: async () => {} });
    expect(status).toBe("ended");
    expect(fake.calls[0]).toEqual({
      sql: "SELECT pg_catalog.pg_notify($1, $2)",
      params: [studioTurnCancelChannel(TURN_ID), studioTurnCancelPayload({ conversationId: CONVERSATION_ID, actorId: ACTOR_ID })],
    });
    const polls = fake.calls.filter(call => call.sql.includes("pg_locks"));
    expect(polls).toHaveLength(3);
    expect(polls[0].params).toEqual([STUDIO_TURN_LOCK_NAMESPACE, CONVERSATION_ID]);
  });

  it("reports pending when the turn is still closing at the wait limit", async () => {
    const fake = db(Number.POSITIVE_INFINITY);
    let clock = 0;
    const status = await requestStudioTurnCancel(
      { conversationId: CONVERSATION_ID, actorId: ACTOR_ID, turnId: TURN_ID },
      { db: fake, waitMs: 1000, pollMs: 200, now: () => clock, sleep: async ms => { clock += ms; } },
    );
    expect(status).toBe("pending");
  });

  it("refuses a malformed turn id before any query", async () => {
    const fake = db(0);
    await expect(requestStudioTurnCancel({ conversationId: CONVERSATION_ID, actorId: ACTOR_ID, turnId: "x" }, { db: fake })).rejects.toThrow("studio_turn_id_invalid");
    expect(fake.query).not.toHaveBeenCalled();
  });
});

describe("turn session LISTEN for Stop", () => {
  function fixture() {
    const statements: string[] = [];
    const emitter = new EventEmitter();
    const client = Object.assign(emitter, {
      query: vi.fn(async (sql: string): Promise<QueryResult> => {
        if (!sql.startsWith("SELECT set_config")) statements.push(sql);
        return { rows: sql.includes("pg_try_advisory_lock") ? [{ locked: true }] : [], command: "SELECT", rowCount: 0, oid: 0, fields: [] };
      }),
      release: vi.fn(),
    }) as unknown as PoolClient & EventEmitter;
    const pool = { connect: vi.fn(async () => client), end: vi.fn(async () => {}) } as unknown as Pick<Pool, "connect" | "end">;
    return { client, pool, statements };
  }

  it("listens on the turn's channel and stops only for its own conversation and asker", async () => {
    const deadline = createStudioDeadline();
    const f = fixture();
    const session = (await acquireStudioTurnSession(CONVERSATION_ID, deadline, { pool: f.pool }))!;
    const onCancel = vi.fn();
    await session.listenForCancel({ turnId: TURN_ID, actorId: ACTOR_ID }, onCancel);
    const channel = studioTurnCancelChannel(TURN_ID);
    expect(f.statements).toContain(`LISTEN ${channel}`);

    f.client.emit("notification", { channel: "kinnso_turn_other", payload: studioTurnCancelPayload({ conversationId: CONVERSATION_ID, actorId: ACTOR_ID }) });
    f.client.emit("notification", { channel, payload: studioTurnCancelPayload({ conversationId: CONVERSATION_ID, actorId: "teammate" }) });
    f.client.emit("notification", { channel, payload: "garbage" });
    expect(onCancel).not.toHaveBeenCalled();

    f.client.emit("notification", { channel, payload: studioTurnCancelPayload({ conversationId: CONVERSATION_ID, actorId: ACTOR_ID }) });
    f.client.emit("notification", { channel, payload: studioTurnCancelPayload({ conversationId: CONVERSATION_ID, actorId: ACTOR_ID }) });
    expect(onCancel).toHaveBeenCalledTimes(1);

    await session.release();
    expect(f.client.listenerCount("notification")).toBe(0);
    expect(f.statements.some(sql => sql.includes("pg_advisory_unlock"))).toBe(true);
    deadline.dispose();
  });
});
