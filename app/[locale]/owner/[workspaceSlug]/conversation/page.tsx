import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { StudioView } from "@/components/studio/studio-view";
import { CampaignReview } from "@/components/studio/campaign-review";
import { StudioReviewBoundary, StudioUnavailable } from "@/components/studio/draft-session";
import { canAccessStudioLocation, resolveStudioScope } from "@/lib/studio/active-scope";
import { studioRepository, toStudioConversation, toStudioMessage } from "@/lib/repositories/studio";
import { readCampaignStates } from "@/lib/repositories/studio-campaign-state";
import { loadStudioCampaignInputs } from "@/lib/studio/campaign-inputs";
import { buildStudioBriefing, type StudioBriefingResult } from "@/lib/studio/context";
import { resolveStudioStarters, studioGoalId } from "@/lib/studio/chips";
import { conversationStudioEnabled, studioCampaignEnabled } from "@/lib/studio/flag";
import { studioText, formatStudioCopy } from "@/lib/studio/copy";
import {
  STUDIO_CONVERSATION_PAGE,
  STUDIO_MESSAGE_PAGE,
  type CampaignCommand,
  type StudioContextSummary,
  type StudioMessage,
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
  if (raw?.review !== undefined && !requestedChatId) return unavailable;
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
  const requestedScope = resolveStudioScope({ ...input, requestedChatId, conversation });
  if (!requestedScope) return unavailable;

  const rows = await repo.listConversations({ workspaceId, actorId, locationId: requestedScope.locationId, limit: STUDIO_CONVERSATION_PAGE });
  const visible = rows.filter(row => row.status === "active" &&
    (requestedScope.locationId === null || row.location_id === null || row.location_id === requestedScope.locationId) &&
    resolveStudioScope({ ...input, requestedChatId: row.id, conversation: row }));
  // Only resume within the exact scope. Workspace-wide rows can still be
  // selected explicitly from a branch, and vice versa from the all-shops rail.
  const askKey = !conversation && !Array.isArray(raw?.ask) ? page.query.ask : undefined;
  const requestedActionId = !conversation && !Array.isArray(raw?.action) && page.query.action && UUID.test(page.query.action)
    ? page.query.action.toLowerCase() : null;
  const resumeLatest = !conversation && !freshChat && !askKey && !requestedActionId;
  let recent = resumeLatest ? visible.find(row => row.location_id === requestedScope.locationId) : undefined;
  if (resumeLatest && !recent && rows.length === STUDIO_CONVERSATION_PAGE) {
    // A full page of newer all-shop rows can push the latest branch chat off the rail.
    const [older] = await repo.listConversations({
      workspaceId, actorId, locationId: requestedScope.locationId, exactLocation: true, limit: 1,
    });
    if (older?.status === "active" && older.location_id === requestedScope.locationId) {
      recent = older;
      visible.push(older);
    }
  }
  const active = conversation ?? recent;
  // The default chat may be shared read-only even when a new chat here would be writable.
  const scope = recent ? resolveStudioScope({ ...input, requestedChatId: recent.id, conversation: recent }) : requestedScope;
  if (!scope) return unavailable;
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

  const eligible = scope.writable && studioCampaignEnabled(workspaceId);
  const entry = freshChat && !Array.isArray(raw?.new) && askKey === "promote_offer";
  let campaignResume: CampaignCommand | undefined;
  if (eligible && active) {
    // A marker alone cannot grant access to the one-time inputs. Check the
    // latest visible run against the current conversation and task permissions.
    const marker = messages.findLast(message => message.conversationId === active.id && message.role === "user" &&
      message.parts.some(part => part.kind === "campaign"))?.parts.find(part => part.kind === "campaign");
    if (marker) {
      const [state] = await readCampaignStates(scope, actorId, [marker.requestId]).catch(() => {
        console.error("[studio] campaign resume lookup failed", { category: "workspace_query_failed" });
        return [];
      });
      if (state && state.status !== "unavailable" && state.runId === marker.runId && state.actionId === marker.actionId &&
          state.command?.conversationId === active.id && state.command.requestId === marker.requestId) {
        campaignResume = state.command;
      }
    }
  }
  const campaignInputs = eligible && (entry || campaignResume)
    ? await loadStudioCampaignInputs({ membership, scope, locale, market: page.ctx.workspace.market, voice: briefing?.briefing.brand.voice })
    : null;

  // Contextual owner links use an allowlisted `?ask=` key, never free text.
  const askCopy = askKey === "explain_priority"
    ? text.deepLink.explainPriority
    : askKey === "compare_priorities"
      ? text.deepLink.comparePriorities
      : askKey === "revise_action" && requestedAction
        ? text.deepLink.reviseAction
        : null;
  const chips = resolveStudioStarters({
    askKey,
    defaults: text.empty.starters,
    briefing: briefing?.promptChips,
    question: askCopy && {
      id: `ask:${askKey}`,
      label: askCopy.label,
      message: formatStudioCopy(askCopy.message, { title: requestedAction?.title ?? "" }),
    },
    action: requestedAction && {
      id: `action:${requestedAction.id}`,
      label: formatStudioCopy(text.empty.actionStarterLabel, { title: requestedAction.title }),
      message: formatStudioCopy(text.empty.actionStarterMessage, { title: requestedAction.title }),
    },
  });

  const studio = (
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
      chips={chips}
      initialGoalId={studioGoalId(askKey)}
      campaignInputs={campaignInputs}
      campaignResume={campaignInputs ? campaignResume : undefined}
    />
  );

  if (raw?.review === undefined || !conversation) return studio;
  // Never resolve a review against a resumed chat, an action from the query,
  // or the first value of an ambiguous version link.
  const requestId = typeof raw.review === "string" && UUID.test(raw.review) ? raw.review.toLowerCase() : null;
  const versionId = typeof raw.version === "string" && UUID.test(raw.version) ? raw.version.toLowerCase() : null;
  let review = null;
  if (eligible && requestId && versionId && raw.action === undefined && raw.actionId === undefined && raw.action_id === undefined) {
    const { loadCampaignReview } = await import("@/lib/workspace/action-detail-props");
    review = await loadCampaignReview({ ...page, locationSlug: scope.locationSlug }, {
      conversationId: conversation.id, requestId, versionId,
    }).catch(() => {
      console.error("[studio] campaign review lookup failed", { category: "workspace_query_failed" });
      return null;
    });
  }
  return <StudioReviewBoundary key={`${workspaceId}:${actorId}:${conversation.id}`} locale={locale} workspaceSlug={page.workspaceSlug}>
    {studio}
    <CampaignReview key={requestId}
      locale={locale} workspaceSlug={page.workspaceSlug} workspaceId={workspaceId} userId={membership.userId}
      locationSlug={scope.locationSlug}
      conversationId={conversation.id} requestId={requestId} review={review} />
  </StudioReviewBoundary>;
}
