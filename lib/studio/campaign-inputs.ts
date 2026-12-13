import "server-only";
import { pauseState } from "@/lib/budgets/pause";
import { llmConfigured } from "@/lib/llm";
import { offerRepository } from "@/lib/repositories/offers";
import { BRAND_VOICES } from "@/lib/workspace/brand";
import type { Offer } from "@/lib/workspace/offers";
import { canOpenBrief, selectCampaignOffers, type CampaignSource, type StudioCampaignInputs } from "./campaign";
import { studioCampaignEnabled } from "./flag";

export type LoadStudioCampaignInputsArgs = CampaignSource & { voice?: string | null };
type Reads = {
  env?: Record<string, string | undefined>;
  list?: (workspaceId: string) => Promise<Offer[]>;
  aiStatus?: StudioCampaignInputs["aiStatus"];
};

/** Load only after explicit entry. No unrelated assets, profile JSON or signed URLs are sent. */
export async function loadStudioCampaignInputs(
  args: LoadStudioCampaignInputsArgs, deps: Reads = {},
): Promise<StudioCampaignInputs | null> {
  const { scope } = args;
  if (!studioCampaignEnabled(scope.workspaceId, deps.env) || !canOpenBrief(args)) return null;
  const aiStatus = deps.aiStatus ?? (pauseState().ai ? "paused" : llmConfigured() ? "ready" : "unconfigured");
  const voice = BRAND_VOICES.find(choice => choice === args.voice) ?? null;
  const base = { locationSlug: scope.locationSlug, aiStatus, voice } as const;
  try {
    const rows = await (deps.list ?? offerRepository().list)(scope.workspaceId);
    const results = selectCampaignOffers(args, rows);
    return { ...base, ...results, status: results.offers.length ? "ready" : "no_offers" };
  } catch {
    return { ...base, status: "unavailable", offers: [], offerCount: 0, otherScopes: false };
  }
}
