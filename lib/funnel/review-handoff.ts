import type { Locale } from "@/lib/locale";

/** This canonical return path carries only navigation intent. Ownership is resolved by the claim flow. */
export function reviewOnboardingHref(locale: Locale, claim: string): string {
  return `/${locale}/owner/onboarding?${new URLSearchParams({ claim, first: "review-response" })}`;
}
