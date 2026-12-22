import "server-only";
import { pilotAiLedger } from "@/lib/repositories/pilot-ai-ledger";
import {
  resolvePilotAiPolicy,
  validatePilotAiScope,
  type PilotAiObservation,
  type PilotAiPolicy,
  type PilotAiReservation,
  type PilotAiReserveResult,
  type PilotAiScope,
} from "@/lib/studio/pilot-ai";

export function pilotAiPolicy(env: Record<string, string | undefined> = process.env): PilotAiPolicy {
  return resolvePilotAiPolicy(env);
}

export async function reservePilotAiAttempt(input: {
  scope: PilotAiScope;
  attemptId: string;
  env?: Record<string, string | undefined>;
}): Promise<PilotAiReserveResult> {
  const policy = resolvePilotAiPolicy(input.env ?? process.env);
  if (policy.state !== "active") return { ok: false, code: "ai_paused" };
  if (!validatePilotAiScope(input.scope) || !policy.allowedWorkspaceIds.includes(input.scope.workspaceId.toLowerCase())) {
    return { ok: false, code: "ai_paused" };
  }
  return pilotAiLedger().reserve({ policy, scope: input.scope, attemptId: input.attemptId });
}

export async function settlePilotAiAttempt(input: {
  reservation: PilotAiReservation;
  observation: PilotAiObservation;
}): Promise<{ ok: true } | { ok: false; code: "ai_accounting_pending" }> {
  try {
    return await pilotAiLedger().settle(input);
  } catch {
    return { ok: false, code: "ai_accounting_pending" };
  }
}
