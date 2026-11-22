import type { Metadata } from "next";

import { ScanningPage } from "@/components/scanning-page";
import { copy, normaliseLocale } from "@/lib/copy";
import { resolveMarketParam } from "@/lib/funnel/pricing";

/**
 * A scan in flight is a private, transient URL keyed by an unguessable job id.
 * It must never be indexed, and it is never statically rendered: the page polls
 * /api/scan/status from the client.
 */
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = normaliseLocale((await params).locale);
  return {
    title: copy[locale].funnel.scanning.title,
    description: copy[locale].funnel.scanning.body,
    robots: { index: false, follow: false },
  };
}

export default async function Scanning({ params, searchParams }: { params: Promise<{ locale: string; jobId: string }>; searchParams: Promise<{ market?: string | string[] }> }) {
  const { locale, jobId } = await params;
  const query = await searchParams;
  const market = resolveMarketParam(typeof query.market === "string" ? query.market : null, locale);
  return <ScanningPage key={jobId} locale={normaliseLocale(locale)} jobId={jobId} market={market} />;
}
