import type { ScanProviderCollection, ScanProviderCollector } from "@sme-scanner/scan-engine";
import { IG_LIMITATION, observedItems, publicInstagram, unavailableTrust } from "./instagram-limit";

export function containInstagram(collection: ScanProviderCollection): ScanProviderCollection {
  const { ig, raw } = collection;
  const evidence = publicInstagram(raw?.ig);
  if (ig.status === "measured" && ig.data?.available === true && evidence &&
    typeof ig.data.username === "string" && ig.data.username.trim() &&
    ig.data.highlights_count === evidence.highlights.length &&
    ig.data.followers === evidence.profile.followers && ig.data.username === evidence.profile.username &&
    observedItems(ig.data.posts_last_12) && observedItems(ig.data.reels_last_12) &&
    Number.isSafeInteger(ig.data.reels_count) && (ig.data.reels_count ?? 0) >= ig.data.reels_last_12.length) return collection;

  const withheld = ig.status === "measured"
    ? { status: "unavailable", limitationCode: IG_LIMITATION } as const
    : ig;
  return {
    ...collection,
    ig: withheld,
    trust: unavailableTrust,
    evidence: collection.evidence?.filter(candidate => candidate.provider !== "instagram"),
    raw: raw && { ...raw, ig: null },
  };
}

export function withEvidenceChecks(collect: ScanProviderCollector): ScanProviderCollector {
  return async (job, stage) => containInstagram(await collect(job, stage));
}
