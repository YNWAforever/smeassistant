import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { StudioView } from "@/components/studio/studio-view";
import { inLocationScope } from "@/lib/auth";
import { studioRepository, toStudioConversation, toStudioMessage } from "@/lib/repositories/studio";
import { buildStudioBriefing, type StudioBriefingResult } from "@/lib/studio/context";
import { ensureStudioStarter } from "@/lib/studio/chips";
import { conversationStudioEnabled } from "@/lib/studio/flag";
import { studioText, formatStudioCopy } from "@/lib/studio/copy";
import {
  STUDIO_CONVERSATION_PAGE,
  STUDIO_MESSAGE_PAGE,
  type StudioContextSummary,
  type StudioConversation,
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
 * Server component: it resolves the member (fail-closed), the `?location=`
 * scope, the caller's own conversation rail, the conversation named by
 * `?chat=` (or the most recent one, so reloading resumes the conversation) and
 * the authorised briefing. Everything the client needs for a first paint is
 * serialisable; all later turns go through `/api/studio/**`.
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

  const allLocations = page.ctx.locations.map((location) => ({ id: location.id, slug: location.slug, name: location.name }));
  // A scoped manager only sees (and may only create in) locations their
  // membership covers; the routes enforce the same rule server-side.
  const locations = membership.role === "manager" && membership.locationScope
    ? allLocations.filter((location) => membership.locationScope!.includes(location.id))
    : allLocations;
  // The `?location=` value may name a location outside the caller's scope
  // (the workspace shell keeps the param); the Studio opens on the primary
  // in-scope location instead of a select with no matching option.
  const initialLocationSlug = page.locationSlug === "all"
    ? "all"
    : locations.some((location) => location.slug === page.locationSlug)
      ? page.locationSlug
      : locations[0]?.slug ?? "all";
  const locationId = initialLocationSlug === "all" ? null : locations.find((location) => location.slug === initialLocationSlug)?.id ?? null;

  const repo = studioRepository();
  // The sidebar is always read for one concrete scope; a later bookmark can move
  // that scope (another visible location, or workspace-wide), so this is reusable
  // after the final scope is known.
  async function readConversationList(scopedLocationId: string | null): Promise<StudioConversation[]> {
    const scopedRows = await repo.listConversations({
      workspaceId,
      actorId,
      // `undefined` lists every conversation the caller owns in the workspace;
      // the repository itself adds workspace-wide rows to a location filter.
      ...(scopedLocationId ? { locationId: scopedLocationId } : {}),
      ...(membership.role === "manager" ? { locationIds: membership.locationScope } : {}),
      limit: STUDIO_CONVERSATION_PAGE,
    });
    return scopedRows.filter((row) => inLocationScope(membership, row.location_id)).map(toStudioConversation);
  }
  let conversations = await readConversationList(locationId);

  // A contextual `?ask=` link starts a fresh conversation so its starter is
  // visible instead of being buried in the most recent thread.
  const askKey = page.query.ask;
  // A workbench action can deep-link here as `?action=`. The id is only used to
  // find an action the briefing already authorises at this location; the new
  // conversation starts empty with a contextual starter, never with a prefilled
  // answer. An unknown/stale id simply opens the normal most-recent view.
  const requestedActionId = page.query.action && UUID.test(page.query.action) ? page.query.action : null;
  // `?chat=` is honoured only for a conversation the caller actually owns. An
  // unknown id is not an error page: the rail still works, so the Studio opens
  // on the most recent conversation instead of a dead end. Archived rows are
  // fetched so a bookmark keeps its history (read-only).
  // The client sets `new=1` when it deliberately starts a fresh chat (including
  // an explicit branch change): SSR must not resurrect the newest thread of the
  // URL/previous scope behind the owner's back.
  const freshChat = page.query.new === "1";
  const requestedChat = !freshChat && page.query.chat && UUID.test(page.query.chat) ? page.query.chat : null;

  let active: StudioConversation | null = requestedChat
    ? conversations.find((conversation) => conversation.id === requestedChat) ?? null
    : null;
  if (!active && requestedChat) {
    const row = await repo.getConversation({ workspaceId, actorId, conversationId: requestedChat });
    // `getConversation` proves workspace membership and conversation access, but
    // not the manager's current location scope; the live message route refuses an
    // out-of-scope conversation with 404, so this SSR transcript must not be an
    // unauthorised reading path around it. A workspace-wide row stays readable.
    if (row && inLocationScope(membership, row.location_id)) {
      active = toStudioConversation(row);
      conversations.unshift(active);
    }
  }
  // An action deep link starts a fresh conversation so its contextual starter is
  // visible; it must not silently continue an unrelated old thread. When there
  // is no deep link, the most recent conversation is resumed.
  if (!requestedChat && !requestedActionId && !askKey && !freshChat && conversations.length > 0) {
    active = conversations[0];
  }

  // SSR must describe the scope of the conversation it actually opens. A
  // `?chat=` bookmark (or the most recent row a workspace-wide chat survives in)
  // can carry a different location than `?location=`, and the client derives its
  // location picker from the active conversation: keeping the URL scope here
  // would leave the picker and the briefing out of step. Only a location this member may see is
  // adopted; an unknown/out-of-scope row keeps the URL scope, exactly as the
  // client's fallback does.
  function conversationScopeSlug(conversation: StudioConversation): string | null {
    if (conversation.locationId === null) return "all";
    return locations.find((location) => location.id === conversation.locationId)?.slug ?? null;
  }
  // A well-formed `?chat=` bookmark can outlive the conversation it names
  // (deleted elsewhere, revoked share, or no longer readable in this manager's
  // scope). It must not strand the Studio on an empty new chat while the sidebar
  // lists accessible history: resume the newest accessible conversation and
  // canonicalise the URL to that thread and its scope, so a later reload cannot
  // silently pick a different "newest" conversation. Explicit starts keep their
  // meaning — `new=1`, `?ask=` and `?action=` never fall back — and an archived
  // bookmark that still resolves was already opened read-only above.
  if (requestedChat && !active && !freshChat && !askKey && !requestedActionId && conversations.length > 0) {
    const fallback = conversations[0];
    const fallbackScope = conversationScopeSlug(fallback) ?? initialLocationSlug;
    const nextQuery = new URLSearchParams();
    for (const [key, value] of Object.entries(page.query)) {
      if (value === undefined || key === "chat" || key === "new" || key === "location") continue;
      nextQuery.set(key, value);
    }
    nextQuery.set("chat", fallback.id);
    nextQuery.set("location", fallbackScope);
    redirect(`/${locale}/owner/${page.workspaceSlug}/conversation?${nextQuery.toString()}`);
  }
  let ssrLocationSlug = active ? conversationScopeSlug(active) ?? initialLocationSlug : initialLocationSlug;
  let ssrLocationId = ssrLocationSlug === "all" ? null : locations.find((location) => location.slug === ssrLocationSlug)?.id ?? null;

  // A failed read has no reliable counts or tasks for the requested scope.
  const loadBriefing = async (locationSlug: string): Promise<StudioBriefingResult | null> => {
    try {
      return await buildStudioBriefing({ membership, locale, locationSlug });
    } catch {
      return null;
    }
  };
  let briefing = await loadBriefing(ssrLocationSlug);
  const text = studioText(locale);

  const requestedAction = requestedActionId
    ? briefing?.briefing.openActions.find((action) => action.id === requestedActionId) ?? null
    : null;
  // An unknown or stale `?action=` behaves like no deep link: resume the most
  // recent conversation. That row can be workspace-wide (or belong to another
  // visible location), so adopt its scope exactly as the explicit `?chat=` path
  // does, and rebuild the briefing when the scope moved.
  if (requestedActionId && !requestedAction && !requestedChat && !askKey && !freshChat && conversations.length > 0) {
    active = conversations[0];
    const fallbackScope = active ? conversationScopeSlug(active) ?? initialLocationSlug : initialLocationSlug;
    if (fallbackScope !== ssrLocationSlug) {
      ssrLocationSlug = fallbackScope;
      ssrLocationId = ssrLocationSlug === "all" ? null : locations.find((location) => location.slug === ssrLocationSlug)?.id ?? null;
      briefing = await loadBriefing(ssrLocationSlug);
    }
  }

  // The sidebar must describe the scope this render finally adopted, not the
  // URL's: a `?chat=` bookmark can be another visible location's thread or a
  // workspace-wide one, and the client derives its branch picker from the active
  // thread. Re-read only when the scope moved; a bookmarked thread older than the
  // newest page is then prepended so it stays selectable in its own scope.
  if (ssrLocationId !== locationId) conversations = await readConversationList(ssrLocationId);
  if (active && !conversations.some((conversation) => conversation.id === active.id)) {
    conversations = [active, ...conversations];
  }

  // Built after every briefing fallback/reload so the summary always describes
  // the briefing actually rendered.
  const contextSummary: StudioContextSummary | null = briefing?.contextSummary ?? null;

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
      locationSlug={ssrLocationSlug}
      locations={locations}
      conversations={conversations}
      activeConversationId={active?.id ?? null}
      initialMessages={messages}
      initialHasMore={hasMore}
      contextSummary={contextSummary}
      chips={chipsWithIg}
      timezone={page.ctx.workspace.timezone}
    />
  );
}
