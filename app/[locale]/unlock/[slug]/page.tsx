import type { Metadata } from "next";

import { UnlockPage } from "@/components/unlock-page";
import { copy, normaliseLocale } from "@/lib/copy";
import { notFound } from "next/navigation";
import { createReportStore } from "@/lib/report/store";
import { recoveryAvailable } from "@/lib/mail/feature-flags";
import { resolveConsentPolicyVersion } from "@/lib/leads/consent";

/** The persisted public job owns the market, including for direct or translated links. */
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = normaliseLocale((await params).locale);
  return {
    title: copy[locale].funnel.unlock.title,
    description: copy[locale].funnel.unlock.body,
    // The unlock form belongs to one specific report, which is itself noindex.
    robots: { index: false, follow: false },
  };
}

export default async function Unlock({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale, slug } = await params;
  const job = await createReportStore().readPublicJobBySlug(slug);
  if (!job) notFound();
  return (
    <UnlockPage
      locale={normaliseLocale(locale)}
      slug={slug}
      market={job.region === "tw" ? "tw" : "hk"}
      recoveryAvailable={recoveryAvailable()}
      consentPolicyVersion={resolveConsentPolicyVersion(process.env.REPORT_CONSENT_POLICY_VERSION)}
    />
  );
}
