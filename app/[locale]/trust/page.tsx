import type { Metadata } from "next";

import { TrustPage } from "@/components/public/trust";
import { normaliseLocale } from "@/lib/copy";
import { resolveConsentPolicyVersion } from "@/lib/leads/consent";

import { publicPageMetadata } from "../_meta";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata(normaliseLocale(locale), "trust");
}

export default async function Trust({ params }: { params: Promise<{ locale: string }> }) {
  return <TrustPage locale={normaliseLocale((await params).locale)} consentPolicyVersion={resolveConsentPolicyVersion(process.env.REPORT_CONSENT_POLICY_VERSION)} />;
}
