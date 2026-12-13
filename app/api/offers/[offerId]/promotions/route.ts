import { json, localeFrom, UUID_RE } from "@/app/api/actions/_shared/mutation";
import { offerErrorResponse, offersDisabledResponse } from "@/app/api/offers/_shared";
import { authorizeWorkspaceRequest } from "@/lib/auth";
import { localized } from "@/lib/domain";
import { actionMutationRepository } from "@/lib/repositories/action-mutations";
import { latestCampaignVersion, type CampaignVersionRef } from "@/lib/repositories/studio-campaign";
import { lockCampaignChat } from "@/lib/repositories/studio-campaign-run";
import { canAccessStudioLocation } from "@/lib/studio/active-scope";
import { CampaignError } from "@/lib/studio/campaign-command";
import { studioCampaignEnabled } from "@/lib/studio/flag";
import { enforceRateLimit, rateLimitedResponse } from "@/lib/security/rate-limit";
import { freshnessText } from "@/lib/workspace/actions";
import { matchesExpectedActor } from "@/lib/workspace/expected-actor";
import { ipHashFor, recordNeonEvent } from "@/lib/workspace/audit";
import { loadOfferScope, withLockedOffer } from "@/lib/workspace/offer-scope";
import { canUseOffer, OfferError } from "@/lib/workspace/offers";
import { templateByKey, type OfferTemplateKey } from "@/lib/workspace/templates";

/**
 * POST /api/offers/[offerId]/promotions { channels?: ("instagram"|"google")[] }
 * -> 201 { actions: [{ channel, actionId, created }] }.
 *
 * One action per channel from a confirmed, unexpired offer, and the only place
 * an offer-backed action is created (R11). Idempotent: the partial unique
 * dedupe index (`offer:<id>:<template>`) makes a repeat or a concurrent
 * double-click return the open action with created:false. No model is called
 * here; drafting is the run route's job, behind its own offer gate.
 */
type Ctx = { params: Promise<{ offerId: string }> };

const TEMPLATE_BY_CHANNEL = {
  instagram: "offer-instagram-post",
  google: "offer-google-post",
} as const satisfies Record<string, OfferTemplateKey>;
type Channel = keyof typeof TEMPLATE_BY_CHANNEL;
const CHANNELS = Object.keys(TEMPLATE_BY_CHANNEL) as Channel[];

type PromotionRequest = { channels: Channel[]; campaign?: { conversationId: string; expectedOfferRevision: number } };

/** The no-channel default belongs exclusively to the legacy Offers flow. */
async function parsePromotion(req: Request): Promise<PromotionRequest | null> {
  const text = await req.text();
  if (!text.trim()) return { channels: CHANNELS };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { channels, conversationId, expectedOfferRevision } = body as Record<string, unknown>;
  let campaign: PromotionRequest["campaign"];
  if ("conversationId" in body || "expectedOfferRevision" in body || "campaign" in body) {
    if (typeof conversationId !== "string" || !UUID_RE.test(conversationId) ||
        typeof expectedOfferRevision !== "number" || !Number.isSafeInteger(expectedOfferRevision) || expectedOfferRevision < 1 ||
        !Array.isArray(channels) || channels.length !== 1 || Object.keys(body).length !== 3) return null;
    campaign = { conversationId: conversationId.toLowerCase(), expectedOfferRevision };
  }
  if (channels === undefined) return { channels: CHANNELS };
  if (!Array.isArray(channels) || channels.length === 0) return null;
  const wanted: Channel[] = [];
  for (const channel of channels) {
    if (typeof channel !== "string" || !CHANNELS.includes(channel as Channel)) return null;
    if (!wanted.includes(channel as Channel)) wanted.push(channel as Channel);
  }
  return { channels: wanted, campaign };
}

export async function POST(req: Request, { params }: Ctx) {
  const disabled = offersDisabledResponse();
  if (disabled) return disabled;
  const { offerId } = await params;
  if (!UUID_RE.test(offerId)) return json({ error: "offerId is invalid" }, 400);
  const request = await parsePromotion(req);
  if (!request) return json({ error: "channels is invalid" }, 400);
  const { channels, campaign } = request;

  try {
    const scope = await loadOfferScope(offerId);
    if (!scope) return json({ error: "not_found" }, 404);
    const auth = await authorizeWorkspaceRequest({ id: scope.workspaceId }, { minRole: "manager" });
    if (!auth.ok) return json({ error: auth.code }, auth.status);
    if (campaign && !studioCampaignEnabled(scope.workspaceId)) return json({ error: "not_found" }, 404);
    if (!matchesExpectedActor(req, auth.user.id, !!campaign)) return json({ error: "actor_changed" }, 403);
    if (!canUseOffer(auth.membership, scope.locationId)) return json({ error: "forbidden" }, 403);

    const limit = await enforceRateLimit({ req, scope: "action_mutation", identifiers: [auth.user.id], failClosed: true });
    if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);

    const locale = localeFrom(req, null);
    const ipHash = ipHashFor(req);
    const actions = await withLockedOffer(scope, auth.membership, "promote", async locked => {
      const { offer, client } = locked;
      if (campaign) {
        if (offer.revision !== campaign.expectedOfferRevision) throw new CampaignError("offer_changed");
        if (!canAccessStudioLocation(locked.member, offer.locationId)) throw new CampaignError("forbidden");
        await lockCampaignChat(client, {
          workspaceId: offer.workspaceId, locationId: offer.locationId, actorId: auth.user.id, conversationId: campaign.conversationId,
        });
      }
      const repo = actionMutationRepository(client);
      const now = new Date();
      const actions: Array<{ channel: Channel; actionId: string; created: boolean; latestVersion?: CampaignVersionRef }> = [];
      for (const channel of channels) {
        const templateKey = TEMPLATE_BY_CHANNEL[channel];
        const template = templateByKey(templateKey);
        const created = await repo.createObjective({
          workspace_id: scope.workspaceId,
          // The run gate requires the action's location to equal the offer's exactly, null included.
          location_id: offer.locationId,
          template_key: templateKey,
          source: "owner_objective",
          source_finding_keys: [],
          title: template.title,
          summary: template.summary,
          evidence: {
            factType: "Recommended",
            source: "Owner offer",
            value: "",
            detail: localized(offer.title, offer.title),
            observedAt: now.toISOString(),
            freshness: freshnessText(now.toISOString(), now),
          },
          priority: "medium",
          priority_score: 50,
          priority_factors: [],
          effort_minutes: template.effortMinutes,
          // The offer_id column answers offer_id on the server; the owner is never asked for it (R3).
          required_inputs: template.requiredInputs.filter((key) => key !== "offer_id"),
          provided_inputs: {},
          action_state: "recommended",
          measurement_state: "not_eligible",
          capability: template.capability,
          dedupe_key: `offer:${offer.id}:${templateKey}`,
          offer_id: offer.id,
        }, locked);
        // Only the scoped campaign flow has locked the writable conversation.
        // A stale offer head is a concurrency token only, never preview text.
        const latest = campaign && !created.created ? await latestCampaignVersion(client, offer, created.id, true, auth.user.id) : null;
        const latestVersion = latest && { ...latest.ref, ...(latest.body && { body: latest.body }) };
        actions.push({ channel, actionId: created.id, created: created.created, ...(latestVersion && { latestVersion }) });
      }
      return actions;
    });
    // Only committed actions are eligible for the best-effort audit.
    for (const action of actions) {
      if (action.created) {
        await recordNeonEvent({
          workspaceId: scope.workspaceId,
          locationId: scope.locationId,
          actorType: "user",
          actorId: auth.user.id,
          event: "action.updated",
          entityType: "action",
          entityId: action.actionId,
          locale,
          ipHash,
          payload: { change: "created", source: "owner_objective", template_key: TEMPLATE_BY_CHANNEL[action.channel], offer_id: scope.offerId },
        });
      }
    }
    return json({ actions }, 201);
  } catch (error) {
    if (error instanceof CampaignError) return json({ error: error.code }, error.status);
    if (error instanceof OfferError) return offerErrorResponse(error);
    return json({ error: "unavailable" }, 503);
  }
}
