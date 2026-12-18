import { createHash, createPublicKey, verify } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { pilotAiLedger, type PilotAiReconcileResult } from "@/lib/repositories/pilot-ai-ledger";
import {
  PILOT_AI_MAX_ATTEMPTS,
  PILOT_AI_MODEL,
  isValidPilotAiReconciliation,
  type PilotAiReconciliation,
} from "@/lib/studio/pilot-ai";

export interface SignedPilotEvidence {
  payload: string;
  signature: string;
}

export interface PilotEvidenceAuthority {
  operatorId: string;
  publicKey: string;
}

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const tokens = z.number().int().min(0).max(2_147_483_647);
const statementSchema = z.object({
  version: z.literal(1),
  budgetDigest: sha256,
  slot: z.number().int().min(1).max(PILOT_AI_MAX_ATTEMPTS),
  attemptId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  providerSessionId: z.string().uuid(),
  operatorId: z.string().uuid(),
  provider: z.literal("opencode"),
  model: z.literal(PILOT_AI_MODEL),
  issuedAt: z.string().datetime(),
  evidenceSha256: sha256,
  evidenceSource: z.enum(["provider_usage_export", "provider_rejection_confirmation"]),
  disposition: z.enum(["reported", "rejected_unbilled"]),
  providerRequestId: z.string().regex(/^[\w.:-]{1,200}$/).optional(),
  inputTokens: tokens,
  outputTokens: tokens,
}).strict();

function rejectEvidence(): never {
  throw new Error("unverified_pilot_evidence");
}

/**
 * Verify an operator-signed statement against a pinned Ed25519 public key.
 * The signature authorizes the exact statement bytes and the separate evidence
 * digest binds the retained provider record. This function performs no network
 * or database operation and never creates keys.
 */
export function verifyPilotAiEvidence(
  signed: SignedPilotEvidence,
  authority: PilotEvidenceAuthority,
  now: Date,
): PilotAiReconciliation {
  try {
    if (signed.payload.length > 4096 || !/^[A-Za-z0-9+/]{86}==$/.test(signed.signature)
        || !authority.publicKey.startsWith("-----BEGIN PUBLIC KEY-----")) rejectEvidence();
    const key = createPublicKey(authority.publicKey);
    if (key.asymmetricKeyType !== "ed25519"
        || !verify(null, Buffer.from(signed.payload), key, Buffer.from(signed.signature, "base64"))) rejectEvidence();
    const parsed = statementSchema.parse(JSON.parse(signed.payload));
    const age = now.getTime() - Date.parse(parsed.issuedAt);
    if (!Number.isFinite(age) || age < 0 || age > 86_400_000 || parsed.operatorId !== authority.operatorId) rejectEvidence();
    const record: PilotAiReconciliation = {
      ...parsed,
      ...(parsed.providerRequestId ? { providerRequestId: parsed.providerRequestId } : {}),
      statementSha256: createHash("sha256").update(signed.payload).digest("hex"),
    };
    if (!isValidPilotAiReconciliation(record)) rejectEvidence();
    return record;
  } catch (error) {
    if (error instanceof Error && error.message === "unverified_pilot_evidence") throw error;
    return rejectEvidence();
  }
}

/**
 * Offline operator recovery. Signature verification precedes any DB access and
 * the database transaction defaults to a dry run. Only the explicit --apply
 * CLI path passes true.
 */
export async function recoverPilotAiUsage(
  pool: Pick<Pool, "connect">,
  signed: SignedPilotEvidence,
  authority: PilotEvidenceAuthority & { allowlist: string; bucketKey: string },
  apply = false,
  now = new Date(),
): Promise<PilotAiReconcileResult> {
  const record = verifyPilotAiEvidence(signed, authority, now);
  return pilotAiLedger(pool).reconcile({ record, bucketKey: authority.bucketKey, operatorAllowlist: authority.allowlist, apply, now });
}
