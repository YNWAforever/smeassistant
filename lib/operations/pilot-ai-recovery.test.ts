import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { expect, it } from "vitest";
import { verifyPilotAiEvidence } from "./pilot-ai-recovery";

const keys = generateKeyPairSync("ed25519");
const otherKeys = generateKeyPairSync("ed25519");
const authority = {
  operatorId: randomUUID(),
  publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
};
const now = new Date("2026-12-16T15:05:00.000Z");
const record = {
  version: 1 as const,
  budgetDigest: "a".repeat(64),
  slot: 6,
  attemptId: randomUUID(),
  workspaceId: randomUUID(),
  providerSessionId: randomUUID(),
  operatorId: authority.operatorId,
  provider: "opencode" as const,
  model: "deepseek-v4.1-flash" as const,
  issuedAt: "2026-12-16T15:04:00.000Z",
  evidenceSha256: "b".repeat(64),
  evidenceSource: "provider_usage_export" as const,
  disposition: "reported" as const,
  providerRequestId: "req-confirmed-1",
  inputTokens: 32,
  outputTokens: 12,
};

function signed(overrides: Record<string, unknown> = {}, privateKey = keys.privateKey) {
  const payload = JSON.stringify({ ...record, ...overrides });
  return { payload, signature: sign(null, Buffer.from(payload), privateKey).toString("base64") };
}

it("verifies a pinned-operator Ed25519 statement and binds its exact payload digest", () => {
  const evidence = signed();
  expect(verifyPilotAiEvidence(evidence, authority, now)).toEqual({
    ...record,
    statementSha256: createHash("sha256").update(evidence.payload).digest("hex"),
  });
});

it("refuses tampered statements, foreign signatures, and unassigned operator keys", () => {
  const original = signed();
  expect(() => verifyPilotAiEvidence({ ...original, payload: signed({ outputTokens: 13 }).payload }, authority, now)).toThrow("unverified_pilot_evidence");
  expect(() => verifyPilotAiEvidence(signed({}, otherKeys.privateKey), authority, now)).toThrow("unverified_pilot_evidence");
  expect(() => verifyPilotAiEvidence(original, { ...authority, publicKey: "" }, now)).toThrow("unverified_pilot_evidence");
  expect(() => verifyPilotAiEvidence(original, { ...authority, operatorId: randomUUID() }, now)).toThrow("unverified_pilot_evidence");
});

it.each([
  { operatorId: randomUUID() },
  { budgetDigest: "a".repeat(63) },
  { slot: 0 },
  { slot: 21 },
  { slot: 1.5 },
  { attemptId: "not-a-uuid" },
  { workspaceId: "not-a-uuid" },
  { providerSessionId: "not-a-uuid" },
  { operatorId: "not-a-uuid" },
  { provider: "other" },
  { model: "other-model" },
  { issuedAt: "2026-12-15T15:04:00.000Z" },
  { issuedAt: "2026-12-16T15:06:00.000Z" },
  { evidenceSha256: "b".repeat(63) },
  { evidenceSha256: "B".repeat(64) },
  { providerRequestId: "bad request id" },
  { inputTokens: -1 },
  { inputTokens: 1.5 },
  { outputTokens: 2147483648 },
  { evidenceSource: "aggregate_account_usage" },
  { disposition: "unknown" },
  { extra: "private provider message" },
])("rejects unsafe or unattributable evidence field %j", override => {
  expect(() => verifyPilotAiEvidence(signed(override), authority, now)).toThrow("unverified_pilot_evidence");
});

it("accepts zero usage only for signed provider confirmation that the request was refused before use", () => {
  const rejection = {
    evidenceSource: "provider_rejection_confirmation",
    disposition: "rejected_unbilled",
    providerRequestId: undefined,
    inputTokens: 0,
    outputTokens: 0,
  };
  expect(verifyPilotAiEvidence(signed(rejection), authority, now)).toMatchObject({
    disposition: "rejected_unbilled",
    evidenceSource: "provider_rejection_confirmation",
    inputTokens: 0,
    outputTokens: 0,
  });
  expect(() => verifyPilotAiEvidence(signed({ ...rejection, outputTokens: 1 }), authority, now)).toThrow("unverified_pilot_evidence");
  expect(() => verifyPilotAiEvidence(signed({ ...rejection, evidenceSource: "provider_usage_export" }), authority, now)).toThrow("unverified_pilot_evidence");
  expect(() => verifyPilotAiEvidence(signed({ ...rejection, providerRequestId: "bad id" }), authority, now)).toThrow("unverified_pilot_evidence");
  expect(() => verifyPilotAiEvidence(signed({ providerRequestId: undefined }), authority, now)).toThrow("unverified_pilot_evidence");
  expect(() => verifyPilotAiEvidence(signed({ evidenceSource: "provider_rejection_confirmation" }), authority, now)).toThrow("unverified_pilot_evidence");
  expect(() => verifyPilotAiEvidence(signed({ inputTokens: 0, outputTokens: 0 }), authority, now)).toThrow("unverified_pilot_evidence");
});
