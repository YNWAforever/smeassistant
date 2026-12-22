import { describe, expect, it } from "vitest";
import { conversationStudioEnabled, studioCampaignEnabled, STUDIO_FLAG_VARIABLE } from "./flag";

describe("conversationStudioEnabled", () => {
  it("is on only for the exact string true", () => {
    expect(STUDIO_FLAG_VARIABLE).toBe("CONVERSATION_STUDIO_ENABLED");
    expect(conversationStudioEnabled({ CONVERSATION_STUDIO_ENABLED: "true" })).toBe(true);
    for (const value of ["", "false", "TRUE", "True", "1", " true", "true ", "yes", undefined]) {
      expect(conversationStudioEnabled({ CONVERSATION_STUDIO_ENABLED: value })).toBe(false);
    }
    expect(conversationStudioEnabled({})).toBe(false);
  });
});

describe("studioCampaignEnabled", () => {
  const id = "47880b7e-61ea-43b2-8f9e-19c40b688b6c";
  const other = "566c6931-cb26-493f-a123-7fdd99513710";
  const env = {
    NODE_ENV: "test", CONVERSATION_HOME_ENABLED: "true", CONVERSATION_STUDIO_ENABLED: "true",
    OFFER_PROMOTIONS_ENABLED: "true", STUDIO_CAMPAIGN_ENABLED: "true",
    STUDIO_CAMPAIGN_WORKSPACE_IDS: `${other}, ${id}`,
  };

  it("requires the pilot and all upstream switches", () => {
    expect(studioCampaignEnabled(id, env)).toBe(true);
    expect(studioCampaignEnabled(id, {})).toBe(false);
    for (const key of Object.keys(env).filter(name => name.endsWith("_ENABLED"))) {
      for (const value of [undefined, "false", "TRUE", "1", "true "]) {
        expect(studioCampaignEnabled(id, { ...env, [key]: value })).toBe(false);
      }
    }
    expect(studioCampaignEnabled(id, { ...env, VERCEL: "1" })).toBe(false);
  });

  it("requires an exact workspace and fails closed on a malformed list", () => {
    for (const ids of [undefined, "", "*", other, `${id},`, `${id}, *`, `bad,${id}`, id.slice(0, 35)]) {
      expect(studioCampaignEnabled(id, { ...env, STUDIO_CAMPAIGN_WORKSPACE_IDS: ids })).toBe(false);
    }
    expect(studioCampaignEnabled(id.slice(0, -1), env)).toBe(false);
  });
});
