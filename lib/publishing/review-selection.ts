import "server-only";
import { z } from "zod";
import { decryptToken, encryptToken } from "@/lib/security/token-crypto";

const identifier = z.string().uuid();
const selection = z.object({
  kind: z.literal("local-gbp-review-selection"),
  actorId: identifier,
  actionId: identifier,
  workspaceId: identifier,
  locationId: identifier,
  connectionId: identifier,
  factsRevisionId: identifier.nullable(),
  baseVersionId: identifier.nullable(),
  placeId: z.string().min(1).max(256),
  reviewName: z.string().max(300).regex(/^accounts\/[A-Za-z0-9_-]+\/locations\/[A-Za-z0-9_-]+\/reviews\/[A-Za-z0-9_-]+$/),
  reviewRevision: z.string().max(80).datetime({ offset: true }),
  expiresAt: z.number().int().positive(),
}).strict();

export type ReviewSelection = z.infer<typeof selection>;
export type ReviewChoiceContext = Omit<ReviewSelection, "kind" | "reviewName" | "reviewRevision" | "expiresAt">;

export function issueReviewSelection(
  context: ReviewChoiceContext, review: { reviewName: string; revision: string }, now = Date.now(),
) {
  const value = selection.parse({
    ...context, kind: "local-gbp-review-selection",
    reviewName: review.reviewName, reviewRevision: review.revision,
    expiresAt: now + 20 * 60_000,
  });
  return encryptToken(JSON.stringify(value));
}

export function readReviewSelection(opaque: string, now = Date.now()): ReviewSelection | null {
  if (opaque.length < 30 || opaque.length > 2600 || !/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/.test(opaque)) return null;
  try {
    const result = selection.safeParse(JSON.parse(decryptToken(opaque)));
    return result.success && result.data.expiresAt > now ? result.data : null;
  } catch {
    return null;
  }
}
