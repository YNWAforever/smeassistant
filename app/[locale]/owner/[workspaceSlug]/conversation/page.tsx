import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { StudioView } from "@/components/studio/studio-view";
import { StudioUnavailable } from "@/components/studio/draft-session";
import { canAccessStudioLocation, resolveStudioScope } from "@/lib/studio/active-scope";
import { studioRepository, toStudioConversation, toStudioMessage } from "@/lib/repositories/studio";
import { buildStudioBriefing, type StudioBriefingResult } from "@/lib/studio/context";
import { ensureStudioStarter } from "@/lib/studio/chips";
import { conversationStudioEnabled } from "@/lib/studio/flag";
import { studioText, formatStudioCopy } from "@/lib/studio/copy";
import {
  STUDIO_CONVERSATION_PAGE,
  STUDIO_MESSAGE_PAGE,
  type StudioContextSummary,
  type StudioMessage,
  type StudioPromptChip,
} from "@/lib/studio/types";
import { loadOwnerPage, ownerPageMetadata, type OwnerPageProps } from "@/lib/workspace/page-context";
import { conversationHomeEnabled } from "@/lib/workspace/conversation-flag";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata(props: OwnerPageProps): Promise<Metadata> {
  if (!conversationStudioEnabled() || !conversationHomeEnabled()) return { title: "Kinnso", robots: { index: false, follow: false } };
  return ownerPageMetadata(props, { en: "Ask Kinnso", zh: "問 Kinnso" });
}

/**
 * Kinnso, the single owner chat surface (canonical `/conversation`).
 *
 * Resolve the member and an explicit chat before choosing the rail or briefing.
 * Only an unqualified visit can resume the most recent chat in this scope.
 *
 * The old `/conversation/studio` URL permanently redirects here. Local browser
 * notes live at `/conversation/notes` and are imported explicitly; they are
 * never deleted automatically.
 */
export default async function StudioPage(props: OwnerPageProps) {
  if (!conversationStudioEnabled() || !conversationHomeEnabled()) notFound();

  const page = await loadOwnerPage(props);
  const { locale, membership } = page;
  const workspaceId = page.ctx.workspace.id;
  const actorId = membership.userId;

  const unavailable = <StudioUnavailable locale={locale} workspaceSlug={page.workspaceSlug} />;
  if (workspaceId !== membership.workspaceId) return unavailable;
  const raw = await props.searchParams;
  const freshChat = page.query.new === "1";
  const requestedChatId = freshChat ? undefined : page.query.chat?.toLowerCase();
  if (!freshChat && (Array.isArray(raw?.chat) || (requestedChatId !== undefined && !UUID.test(requestedChatId)))) return unavailable;
  const repo = studioRepository();
  const conversation = requestedChatId
    ? await repo.getConversation({ workspaceId, actorId, conversationId: requestedChatId })
    : null;
  const locations = page.ctx.locations
    .filter(location => canAccessStudioLocation(membership, location.id))
    .map(({ id, slug, name }) => ({ id, slug, name }));
  const defaultLocation = locations.find(location => location.slug === page.locationSlug) ?? locations[0];
  const requestedLocationSlug = page.query.location ?? defaultLocation?.slug ?? "all";
  const input = { membership, locations, requestedLocationSlug };
  const scope = resolveStudioScope({ ...input, requestedChatId, conversation });
  if (!scope) return unavailable;

  const rows = await repo.listConversations({ workspaceId, actorId, locationId: scope.locationId, limit: STUDIO_CONVERSATION_PAGE });
  const visible = rows.filter(row => row.status === "active" &&
    (scope.locationId === null || row.location_id === null || row.location_id === scope.locationId) &&
    resolveStudioScope({ ...input, requestedChatId: row.id, conversation: row }));
  // Only resume within the exact scope. Workspace-wide rows can still be
  // selected explicitly from a branch, and vice versa from the all-shops rail.
  const askKey = !conversation && !Array.isArray(raw?.ask) ? page.query.ask : undefined;
  const requestedActionId = !conversation && !Array.isArray(raw?.action) && page.query.action && UUID.test(page.query.action)
    ? page.query.action.toLowerCase() : null;
  const recent = !conversation && !freshChat && !askKey && !requestedActionId
    ? visible.find(row => row.location_id === scope.locationId) : undefined;
  const active = conversation ?? recent;
  const conversations = visible.map(toStudioConversation);
  if (conversation) {
    const index = conversations.findIndex(row => row.id === conversation.id);
    if (index < 0) conversations.unshift(toStudioConversation(conversation));
    else conversations[index] = toStudioConversation(conversation);
  }

  // A failed briefing must never retry against a different shop.
  const briefing: StudioBriefingResult | null = await buildStudioBriefing({
    membership, locale, locationSlug: scope.locationSlug,
  }).catch(() => null);
  const text = studioText(locale);
  const contextSummary: StudioContextSummary = briefing?.contextSummary ?? {
    locationName: null,
    latestScan: null,
    openActions: [],
    waitingVersions: 0,
    google: null,
    pendingInputs: 0,
    brandFactCount: 0,
  };

  // A workbench action can deep-link here as `?action=`. The id is only used to
  // find an action the briefing already authorises at this location; the new
  // conversation starts empty with a contextual starter, never with a prefilled
  // answer. An unknown action contributes no facts.
  const requestedAction = requestedActionId
    ? briefing?.briefing.openActions.find((action) => action.id === requestedActionId) ?? null
    : null;

  let messages: StudioMessage[] = [];
  let hasMore = false;
  if (active) {
    const rows = await repo.listMessages({
      workspaceId,
      actorId,
      conversationId: active.id,
      // One extra row tells the page whether older turns exist; the rendered
      // window keeps the newest page in ascending order.
      limit: STUDIO_MESSAGE_PAGE + 1,
    });
    hasMore = rows.length > STUDIO_MESSAGE_PAGE;
    messages = (hasMore ? rows.slice(rows.length - STUDIO_MESSAGE_PAGE) : rows).map((row) => toStudioMessage(row, actorId));
  }

  // Contextual owner links use an allowlisted `?ask=` key, never free text.
  const askCopy = askKey === "explain_priority"
    ? text.deepLink.explainPriority
    : askKey === "compare_priorities"
      ? text.deepLink.comparePriorities
      : askKey === "revise_action"
        ? text.deepLink.reviseAction
        : null;
  // Home's three suggestions use the same allowlist but reuse the briefing's
  // model-backed starter copy, so a single click still starts a specific task.
  const starterForAsk = askKey === "write_ig"
    ? text.empty.starters.find((starter) => starter.id === "starter_ig")
    : askKey === "reply_reviews"
      ? text.empty.starters.find((starter) => starter.id === "starter_draft")
      : askKey === "plan_week"
        ? text.empty.starters.find((starter) => starter.id === "starter_priorities")
        : undefined;
  const resolvedAsk = askCopy ?? starterForAsk;
  const askChip: StudioPromptChip | null = askKey && resolvedAsk
    ? {
        id: `ask:${askKey}`,
        label: resolvedAsk.label,
        message: formatStudioCopy(resolvedAsk.message, { title: requestedAction?.title ?? "" }),
      }
    : null;
  const chips: StudioPromptChip[] = [
    ...(askChip ? [askChip] : []),
    ...(requestedAction
      ? [{
          id: `action:${requestedAction.id}`,
          label: formatStudioCopy(text.empty.actionStarterLabel, { title: requestedAction.title }),
          message: formatStudioCopy(text.empty.actionStarterMessage, { title: requestedAction.title }),
        }]
      : []),
    ...(briefing?.promptChips ?? text.empty.starters.map((starter) => ({ id: starter.id, label: starter.label, message: starter.message }))),
  ];
  // The model-backed IG workflow starter must remain reachable even when the
  // briefing replaces the generic starters with contextual chips.
  const chipsWithIg = ensureStudioStarter(chips, text.empty.starters, "starter_ig");

  return (
    <StudioView
      locale={locale}
      workspaceId={workspaceId}
      workspaceName={page.ctx.workspace.name}
      workspaceSlug={page.workspaceSlug}
      userId={membership.userId}
      role={membership.role}
      locationSlug={scope.locationSlug}
      allowWorkspaceWide={canAccessStudioLocation(membership, null)}
      locations={locations}
      conversations={conversations}
      activeConversationId={active?.id ?? null}
      initialMessages={messages}
      initialHasMore={hasMore}
      contextSummary={contextSummary}
      chips={chipsWithIg}
    />
  );
}
