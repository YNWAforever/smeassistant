import { randomUUID } from "node:crypto";

// Only the acceptance worker creates these ids. The Next child receives the
// list at startup, before individual tests seed their disposable merchants.
const ids = Array.from({ length: 32 }, () => randomUUID());
let cursor = 0;
export const campaignFixtureIds = ids.join(",");

export function nextCampaignWorkspace(): string {
  if (cursor >= ids.length) throw new Error("Campaign fixture cohort exhausted");
  return ids[cursor++];
}
