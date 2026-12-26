export const IG_LIMITATION = "IG_EVIDENCE_INCOMPLETE";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function observedItems(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every(item => record(item) && typeof item.id === "string" && item.id.trim() !== "");
}

export function publicInstagram(value: unknown) {
  if (!record(value) || !record(value.profile) || value.profile.is_private === true ||
      typeof value.profile.followers !== "number" || !Number.isSafeInteger(value.profile.followers) ||
      value.profile.followers <= 0 || !observedItems(value.highlights) ||
      !observedItems(value.posts) || !observedItems(value.reels)) return null;
  return { profile: value.profile, highlights: value.highlights, posts: value.posts, reels: value.reels };
}

export function ambiguousInstagramFinding(finding: { finding_key: string; evidence?: Record<string, unknown> | null }) {
  const count = finding.evidence?.highlights_count;
  return finding.finding_key === "ig.reels_missing" ||
    (finding.finding_key === "ig.story_highlights_missing" &&
      !(typeof count === "number" && Number.isSafeInteger(count) && count > 0));
}

export const unavailableInstagram = {
  status: "unavailable", confidence: "none", score: null, evidenceCollectedAt: null, limitationCode: IG_LIMITATION,
} as const;

export const unavailableTrust = { ...unavailableInstagram, limitationCode: "TRUST_NOT_MEASURED" };

export function limitedInstagramModule(modules: unknown): boolean {
  if (!record(modules) || !record(modules.ig)) return false;
  const findings = modules.ig.findings;
  return Array.isArray(findings) && findings.some(finding =>
    record(finding) && typeof finding.finding_key === "string" && ambiguousInstagramFinding({
      finding_key: finding.finding_key,
      evidence: record(finding.evidence) ? finding.evidence : null,
    }));
}

export function ambiguousStoredInstagram(raw: unknown) {
  if (!record(raw) || !Object.hasOwn(raw, "ig")) return false;
  const instagram = raw.ig;
  return !record(instagram) || (record(instagram.profile) && instagram.profile.is_private === true) ||
    (Object.hasOwn(instagram, "highlights") && !observedItems(instagram.highlights));
}
