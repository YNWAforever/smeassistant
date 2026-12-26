import { GBP_REPLY_MAX_BYTES } from "./eligibility";
import { reviewPilotCopy } from "@/lib/copy-review-pilot";

const acknowledgements = new Set([
  ...Object.values(reviewPilotCopy).map(copy => copy.thanks),
  "Thank you for your feedback.", "Thanks for sharing your feedback.", "Thank you for your review.",
  "Thanks for the rating.", "Thank you for rating us.",
  "多謝你嘅評價。", "多謝你分享意見。", "多謝你嘅評分。",
  "謝謝您的評價。", "謝謝您分享意見。", "謝謝您的評分。",
]);

const invitations = new Set([
  "Please contact us if you’d like to share more.", "Please contact us if you'd like to share more.",
  "如果想分享更多意見，歡迎聯絡我哋。", "如果您想分享更多意見，歡迎與我們聯絡。",
]);

export function singleReviewBody(input: string):
  { ok: true; body: string } | { ok: false; reason: "empty_body" | "too_long" | "bundle_export_only" | "review_copy_only" } {
  const body = input.trim();
  if (!body) return { ok: false, reason: "empty_body" };
  if (Buffer.byteLength(input, "utf8") > GBP_REPLY_MAX_BYTES) return { ok: false, reason: "too_long" };
  if (/^\s*(?:\d+[.)]|>|[-*]\s)/m.test(body)) return { ok: false, reason: "bundle_export_only" };
  if (acknowledgements.has(body)) return { ok: true, body };
  for (const acknowledgement of acknowledgements) {
    if (body.startsWith(acknowledgement) && invitations.has(body.slice(acknowledgement.length).trim())) return { ok: true, body };
  }
  return { ok: false, reason: "review_copy_only" };
}
