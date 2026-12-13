import { conversationHomeEnabled } from "../workspace/conversation-flag";
import { offerPromotionsEnabled } from "../workspace/offers-flag";

/**
 * Conversation Studio feature flag (design §2 S7, §4).
 *
 * On only for the exact string "true"; anything else (unset, "TRUE", "1",
 * " true") keeps the Studio as absent as before the slice: the conversation
 * workbench shows no entry, `…/conversation/studio` 404s and every
 * `/api/studio/**` route returns 404 before it touches auth, the limiter or the
 * database. The conversation workbench's own `CONVERSATION_HOME_ENABLED` flag
 * is required too; both are server-only.
 *
 * The environment record is a parameter so tests never depend on the ambient
 * process environment and a caller can pass an explicit one.
 */
export const STUDIO_FLAG_VARIABLE = "CONVERSATION_STUDIO_ENABLED" as const;

export function conversationStudioEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[STUDIO_FLAG_VARIABLE] === "true";
}

const workspaceUuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Server-only cohort check. A bad entry disables the entire rollout. */
export function studioCampaignEnabled(workspaceId: string, env: Record<string, string | undefined> = process.env): boolean {
  if (env.STUDIO_CAMPAIGN_ENABLED !== "true" || !conversationHomeEnabled(env) ||
      !conversationStudioEnabled(env) || !offerPromotionsEnabled(env)) return false;
  const ids = env.STUDIO_CAMPAIGN_WORKSPACE_IDS?.split(",").map(id => id.trim().toLowerCase());
  return !!ids && ids.every(id => workspaceUuid.test(id)) && ids.includes(workspaceId.toLowerCase());
}
