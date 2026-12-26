import "server-only";
import { findLocationForPlace, getReview, reviewNameIsUnder } from "@/lib/oauth/google-reviews";
import { GBP_SCOPE_REQUIRED } from "@/lib/oauth/google-connection";
import { publishingRepository } from "@/lib/repositories/publishing";
import { GbpConnectionError } from "./connection";
import { replyPilotFetch } from "./reply-pilot-transport";

export async function withPilotAccess<T>(
  workspaceId: string, connectionId: string, read: (token: string) => Promise<T>,
): Promise<T> {
  if (!replyPilotFetch()) throw new GbpConnectionError("connection_expired");
  const current = await publishingRepository().activeGbpConnection(workspaceId);
  if (current?.id !== connectionId || !current.scopes.includes(GBP_SCOPE_REQUIRED) ||
      (current.expiresAt && !(Date.parse(current.expiresAt) > Date.now()))) throw new GbpConnectionError("connection_expired");
  return read("local-fixture");
}

export async function currentPilotReview(input: {
  workspaceId: string; connectionId: string; placeId: string; reviewName: string; reviewRevision: string;
}) {
  const transport = replyPilotFetch();
  if (!transport) return null;
  return withPilotAccess(input.workspaceId, input.connectionId, async token => {
    const location = await findLocationForPlace(token, input.placeId, transport);
    if (!location || !reviewNameIsUnder(input.reviewName, location)) return null;
    const review = await getReview(token, input.reviewName, transport);
    return review.revision === input.reviewRevision ? review : null;
  });
}
