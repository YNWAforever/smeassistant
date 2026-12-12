import { resolveBrandProvidedInputs, SERVER_RESOLVABLE_INPUT_KEYS, type ResolvableBrandFacts } from "./evidence-inputs";

/**
 * QA F-09 / F-04 follow-up (2026-12-12 re-test): "Your answers" was built only
 * from the FAQ questions a scan supplies, so anything else the owner typed into
 * a task's form (an approved claim, a booking link, or FAQ answers when the scan
 * gave no questions) was used for the draft and then shown nowhere.
 *
 * This lists every answer the owner typed on the task, in the task's input
 * order. It leaves out what the task page already shows another way (scan FAQ
 * questions, scanned reviews), choice markers that are not answers, and values
 * a run copied in from the brand profile: those are the brand's, not answers.
 */
export interface OwnerAnswerField {
  key: string;
  saved: string;
  /** The shop-profile fact this answer can be saved as, or null when no profile field fits. */
  profileFactKey: string | null;
}

/** Inputs whose answer has an obvious home in the shop profile's facts (same keys the FAQ questions use). */
const PROFILE_FACT_KEYS: Readonly<Record<string, string>> = {
  opening_hours: "opening_hours",
  cta_link: "booking_contact",
};

/** Keys that are choices, links to other records or bookkeeping, not something the owner answered in words. */
const NOT_ANSWERS = new Set<string>([
  ...SERVER_RESOLVABLE_INPUT_KEYS,
  "offer_id",
  "asset_or_text_only",
  "asset_id",
  "text_only",
  "selected_reviews",
]);

export function ownerTypedAnswers(input: {
  requiredInputs: readonly string[];
  provided: Readonly<Record<string, unknown>>;
  /** Keys already shown as scan-derived FAQ questions. */
  faqKeys: ReadonlySet<string>;
  brand: ResolvableBrandFacts;
}): OwnerAnswerField[] {
  const fromBrand = resolveBrandProvidedInputs(input.brand);
  const ownerFactKeys = Object.keys(input.provided).filter((key) => key.startsWith("owner_fact_")).sort();
  const keys = [...new Set([...input.requiredInputs, ...ownerFactKeys])];
  const answers: OwnerAnswerField[] = [];
  for (const key of keys) {
    if (NOT_ANSWERS.has(key) || input.faqKeys.has(key)) continue;
    const value = input.provided[key];
    if (typeof value !== "string" || !value.trim()) continue;
    const saved = value.trim();
    if (fromBrand[key] !== undefined && fromBrand[key].trim() === saved) continue;
    answers.push({ key, saved, profileFactKey: PROFILE_FACT_KEYS[key] ?? null });
  }
  return answers;
}
