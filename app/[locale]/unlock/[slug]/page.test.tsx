import { afterEach, expect, it, vi } from "vitest";
import UnlockPage, { dynamic as unlockRendering } from "./page";
import PrivacyPage, { dynamic as privacyRendering } from "../../legal/privacy/page";
import TermsPage, { dynamic as termsRendering } from "../../legal/terms/page";
import { LEGAL_POLICY_VERSION } from "@/lib/legal/policy";
import TrustPage, { dynamic as trustRendering } from "../../trust/page";

vi.mock("@/lib/report/store", () => ({ createReportStore: () => ({ readPublicJobBySlug: async () => ({ region: "hk" }) }) }));

afterEach(() => vi.unstubAllEnvs());
it.each(["en", "zh-HK", "zh-TW"])("publishes the same server-resolved policy on notice, privacy and terms in %s", async locale => {
  vi.stubEnv("REPORT_CONSENT_POLICY_VERSION", "published-test-version");
  const unlock = await UnlockPage({ params: Promise.resolve({ locale, slug: "fixture" }), searchParams: Promise.resolve({}) });
  expect(unlock.props.consentPolicyVersion).toBe("published-test-version");
  const trust = await TrustPage({ params: Promise.resolve({ locale }) });
  expect(trust.props.consentPolicyVersion).toBe("published-test-version");
  expect(trustRendering).toBe("force-dynamic");
  for (const Page of [PrivacyPage, TermsPage]) {
    const legal = await Page({ params: Promise.resolve({ locale }) });
    expect(legal.props.versionLabel).toContain("published-test-version");
  }
  expect([unlockRendering, privacyRendering, termsRendering]).toEqual(["force-dynamic", "force-dynamic", "force-dynamic"]);
});
it("uses the published default when the override is blank", async () => {
  vi.stubEnv("REPORT_CONSENT_POLICY_VERSION", "  ");
  const unlock = await UnlockPage({ params: Promise.resolve({ locale: "en", slug: "fixture" }), searchParams: Promise.resolve({}) });
  expect(unlock.props.consentPolicyVersion).toBe(LEGAL_POLICY_VERSION);
});
