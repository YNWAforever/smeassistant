import type { Metadata } from "next";
import { resolveMarketParam } from "@/lib/funnel/pricing";

import { LandingPage } from "@/components/landing-page";
import { publicBilling } from "@/lib/commercial/presentation";
import { copy, normaliseLocale } from "@/lib/copy";
import { phrases } from "@/lib/typography/phrases";

import { publicPageMetadata } from "./_meta";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  return publicPageMetadata(normaliseLocale(locale), "landing");
}

export default async function Landing({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<{ market?: string | string[] }> }) {
  const locale = normaliseLocale((await params).locale);
  const query = await searchParams;
  const market = resolveMarketParam(typeof query.market === "string" ? query.market : null, locale);
  return <LandingPage locale={locale} market={market} billing={publicBilling()} heroPhrases={phrases(copy[locale].site.hero.title, locale)} />;
}
