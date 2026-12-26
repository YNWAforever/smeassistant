import type { GbpReviewTarget } from "@/lib/oauth/google-reviews";

const PREFIX_CODE_POINTS = 40;

/** NFC, collapsed and trimmed whitespace, lower case, then the first 40 code points. */
function prefix(text: string): string {
  const normalized = text.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase();
  return Array.from(normalized).slice(0, PREFIX_CODE_POINTS).join("");
}

/**
 * Suggest a review only when exactly one excerpt matches the draft source.
 * Never fall back to the newest review. The owner still confirms the target.
 */
export function preselectTarget(targets: GbpReviewTarget[], candidateTexts: string[]): string | null {
  const candidates = new Set(candidateTexts.map(prefix).filter((value) => value !== ""));
  if (candidates.size === 0) return null;
  const matches = targets.filter((target) => {
    const excerpt = prefix(target.excerpt);
    return excerpt !== "" && candidates.has(excerpt);
  });
  return matches.length === 1 ? matches[0].reviewName : null;
}
