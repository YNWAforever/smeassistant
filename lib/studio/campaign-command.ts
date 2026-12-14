import { z } from "zod";
import type { CampaignCommand } from "./types";

const id = z.string().uuid().transform(value => value.toLowerCase());
const text = z.string().trim().min(1).max(240).refine(value => !value.includes("\0"));
const optionalText = z.preprocess(value => typeof value === "string" && !value.trim() ? undefined : value, text.optional());
const schema = z.object({
  requestId: id,
  conversationId: id,
  offerId: id,
  expectedOfferRevision: z.number().int().positive().safe(),
  channel: z.enum(["google", "instagram"]),
  baseVersionId: id.nullable(),
  brief: z.object({ goal: text, audience: optionalText, bookingInstruction: optionalText }).strict(),
  voice: z.enum(["warm", "professional", "playful", "direct"]).optional(),
  refinement: text.optional(),
  inheritedLimit: z.number().int().positive().max(99999).nullable().optional(),
}).strict().refine(command => command.refinement ? command.baseVersionId !== null : command.inheritedLimit === undefined);

export type CampaignFailure = "invalid_campaign" | "forbidden" | "offer_changed" | "version_conflict"
  | "request_conflict" | "conversation_busy" | "conversation_unavailable";

export class CampaignError extends Error {
  constructor(readonly code: CampaignFailure) {
    super(code);
    this.name = "CampaignError";
  }

  get status() {
    if (this.code === "invalid_campaign") return 400;
    if (this.code === "forbidden") return 403;
    if (this.code === "conversation_unavailable") return 404;
    return 409;
  }
}

/** Reject extra facts and mixed commands instead of silently falling back to a generic run. */
export function parseCampaignCommand(raw: unknown): CampaignCommand {
  const result = schema.safeParse(raw);
  if (!result.success) throw new CampaignError("invalid_campaign");
  const { goal, audience, bookingInstruction } = result.data.brief;
  return { ...result.data, brief: { goal, ...(audience && { audience }), ...(bookingInstruction && { bookingInstruction }) } };
}
