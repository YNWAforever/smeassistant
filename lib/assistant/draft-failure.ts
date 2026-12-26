import { t } from "@/lib/i18n";

/**
 * A failed assistant draft stores its reason code in action_runs.error
 * (lib/repositories/artifacts.ts recordAssistantDraftFailure). Owners see a
 * short label in their locale instead of the code. Any other error string is
 * returned unchanged: task runs already store owner-facing text. Client-safe.
 */
const DRAFT_FAILURE_KEYS: Record<string, string> = {
  provider_usage_pending: "draftFailure.statusUnconfirmed",
  ai_accounting_pending: "draftFailure.accountingPending",
  ai_budget_reached: "draftFailure.providerLimited",
  usage_record_failed: "draftFailure.statusUnconfirmed",
  facts_needed: "draftFailure.factsNeeded",
  unconfirmed_business_fact: "draftFailure.unconfirmedBusinessFact",
  invalid_output: "draftFailure.invalidOutput",
  no_model_output: "draftFailure.noModelOutput",
  provider_unconfigured: "draftFailure.serviceUnavailable",
  provider_auth_failed: "draftFailure.serviceUnavailable",
  ai_paused: "draftFailure.serviceUnavailable",
  provider_rate_limited: "draftFailure.providerLimited",
  provider_unavailable: "draftFailure.tryLater",
  timeout: "draftFailure.tryLater",
  network_error: "draftFailure.tryLater",
  invalid_provider_response: "draftFailure.tryLater",
  version_conflict: "draftFailure.newerVersionSaved",
};

export function runErrorLabel(locale: string, error: string): string {
  const key = Object.hasOwn(DRAFT_FAILURE_KEYS, error) ? DRAFT_FAILURE_KEYS[error] : undefined;
  return key ? t(locale, key) : error;
}
