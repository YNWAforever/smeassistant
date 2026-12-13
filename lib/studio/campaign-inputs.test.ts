import { expect, it, vi } from "vitest";
import { loadStudioCampaignInputs, type LoadStudioCampaignInputsArgs } from "./campaign-inputs";

const workspaceId = "47880b7e-61ea-43b2-8f9e-19c40b688b6c";
const env = {
  NODE_ENV: "test", CONVERSATION_HOME_ENABLED: "true", CONVERSATION_STUDIO_ENABLED: "true",
  OFFER_PROMOTIONS_ENABLED: "true", STUDIO_CAMPAIGN_ENABLED: "true", STUDIO_CAMPAIGN_WORKSPACE_IDS: workspaceId,
};
const args: LoadStudioCampaignInputsArgs = {
  membership: { workspaceId, userId: "user", workspaceSlug: "shop", email: "owner@example.test", role: "manager", locationScope: ["a"] },
  scope: { workspaceId, locationId: "a", locationSlug: "shop-a", writable: true, conversationId: null },
  locale: "zh-TW", market: "hk",
};

it("readable is not necessarily promotable", async () => {
  const list = vi.fn(async () => []);
  for (const locationId of ["b", null]) {
    expect(await loadStudioCampaignInputs({ ...args, scope: { ...args.scope, locationId } }, { env, list })).toBeNull();
  }
  expect(await loadStudioCampaignInputs({ ...args, membership: { ...args.membership, role: "viewer" } }, { env, list })).toBeNull();
  expect(list).not.toHaveBeenCalled();
});

it("returns missing voice for unsupported brand text and preserves the provider state", async () => {
  expect(await loadStudioCampaignInputs({ ...args, voice: "unconfirmed" }, { env, list: async () => [], aiStatus: "unconfigured" }))
    .toMatchObject({ voice: null, aiStatus: "unconfigured", status: "no_offers" });
});
