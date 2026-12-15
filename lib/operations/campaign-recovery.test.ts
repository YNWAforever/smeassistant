import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { expect, it } from "vitest";
import { beginProviderUsage, settleProviderUsage } from "../workspace/provider-usage";
import { verifyEvidence, reconcileAttempt } from "./campaign-recovery";

const keys = generateKeyPairSync("ed25519");
const authority = { operatorId: randomUUID(), publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString() };
const runId = randomUUID(), attemptId = randomUUID();
const ref = { id: attemptId, provider: "opencode" as const, sessionId: runId, model: "deepseek-v4.1-flash", startedAt: "2026-12-14T05:00:00.000Z" };
const now = new Date("2026-12-14T05:15:00.000Z");
const record = { version: 1, workspaceId: randomUUID(), runId, attemptId, operatorId: authority.operatorId,
  startedAt: ref.startedAt, model: ref.model, evidenceSha256: "c".repeat(64), issuedAt: "2026-12-14T05:14:00.000Z",
  match: { source: "opencode_session", id: runId }, disposition: "reported", inputTokens: 200, outputTokens: 80 };
const signed = (over = {}) => {
  const payload = JSON.stringify({ ...record, ...over });
  return { payload, signature: sign(null, Buffer.from(payload), keys.privateKey).toString("base64") };
};
const verify = (over = {}) => verifyEvidence(signed(over), authority, now);
const usage = settleProviderUsage(beginProviderUsage(null, ref), attemptId, {
  state: "unknown", reason: "provider_unavailable", usage: { inputTokens: null, outputTokens: null },
}, now.toISOString());

it("accepts measured usage once, without mutating the previous ledger", () => {
  const next = reconcileAttempt(usage, verify(), now);
  expect(next).toMatchObject({ status: "complete", inputTokens: 200, outputTokens: 80 });
  expect(next.costUsd).toBeGreaterThan(0);
  expect(usage.status).toBe("unknown");
  expect(() => reconcileAttempt(next, verify(), now)).toThrow();
});
it("only a confirmed no-charge rejection can settle both counts as zero", () => {
  expect(reconcileAttempt(usage, verify({ disposition: "rejected_unbilled", inputTokens: 0, outputTokens: 0 }), now))
    .toMatchObject({ status: "complete", costUsd: 0 });
  expect(() => verify({ disposition: "rejected_unbilled" })).toThrow();
  expect(() => verify({ inputTokens: 0, outputTokens: 0 })).toThrow();
});
it("refuses tampering, foreign keys, unassigned operators and stale evidence", () => {
  expect(() => verifyEvidence({ ...signed(), payload: signed({ outputTokens: 40 }).payload }, authority, now)).toThrow();
  expect(() => verifyEvidence(signed(), { ...authority, publicKey: "" }, now)).toThrow();
  for (const patch of [{ operatorId: randomUUID() }, { inputTokens: null }, { outputTokens: -1 }, { inputTokens: 0.2 },
    { issuedAt: "2026-12-01T00:00:00.000Z" }, { issuedAt: "2026-12-15T00:00:00.000Z" }, { evidenceSha256: "" },
    { extra: "private" }, { match: { source: "timestamp", id: ref.startedAt } }]) expect(() => verify(patch)).toThrow();
});
it("refuses a different model, attempt, start time or ambiguous session match", () => {
  for (const patch of [{ model: "other" }, { attemptId: randomUUID() }, { startedAt: now.toISOString() },
    { match: { source: "opencode_session", id: randomUUID() } }]) {
    expect(() => reconcileAttempt(usage, verify(patch), now)).toThrow();
  }
  const multi = beginProviderUsage(usage, { ...ref, id: randomUUID() });
  expect(() => reconcileAttempt(multi, verify(), now)).toThrow();
});
it("does not infer a provider or session from model name alone", () => {
  for (const patch of [{ provider: undefined }, { sessionId: randomUUID() }]) {
    const altered = { ...usage, attempts: { [attemptId]: { ...usage.attempts[attemptId], ...patch } } };
    expect(() => reconcileAttempt(altered, verify(), now)).toThrow();
  }
});

it("only fills verified gaps and never changes a known token count or disposition", () => {
  const partial = settleProviderUsage(beginProviderUsage(null, ref), attemptId, {
    state: "reported", usage: { inputTokens: 200, outputTokens: null },
  }, now.toISOString());
  expect(() => reconcileAttempt(partial, verify({ inputTokens: 201 }), now)).toThrow();
  expect(reconcileAttempt(partial, verify(), now)).toMatchObject({ status: "complete", inputTokens: 200, outputTokens: 80 });
  const rejected = settleProviderUsage(beginProviderUsage(null, ref), attemptId, {
    state: "rejected", usage: { inputTokens: null, outputTokens: null },
  }, now.toISOString());
  expect(() => reconcileAttempt(rejected, verify(), now)).toThrow();
  expect(reconcileAttempt(rejected, verify({ disposition: "rejected_unbilled", inputTokens: 0, outputTokens: 0 }), now))
    .toMatchObject({ status: "complete", costUsd: 0 });
});

it("preserves another attempt and requires the existing request ID if present", () => {
  const one = settleProviderUsage(usage, attemptId, { state: "unknown", usage: { inputTokens: null, outputTokens: null },
    providerRequestId: "req1" }, now.toISOString());
  expect(() => reconcileAttempt(one, verify(), now)).toThrow();
  expect(() => reconcileAttempt(one, verify({ match: { source: "request", id: "wrong" } }), now)).toThrow();
  const multi = beginProviderUsage(one, { ...ref, id: randomUUID() });
  expect(reconcileAttempt(multi, verify({ match: { source: "request", id: "req1" } }), now)).toMatchObject({
    status: "pending", knownInputTokens: 200, inputTokens: null, costUsd: null,
  });
});

it("allows signed session evidence to settle measured tokens whose request ID was missing", () => {
  const held = settleProviderUsage(beginProviderUsage(null, ref), attemptId, {
    state: "unknown", reason: "missing_provider_request_id", usage: { inputTokens: 200, outputTokens: 80 },
  }, now.toISOString());
  expect(() => reconcileAttempt(held, verify({ inputTokens: 201 }), now)).toThrow();
  expect(reconcileAttempt(held, verify(), now)).toMatchObject({ status: "complete", inputTokens: 200, outputTokens: 80 });
});
