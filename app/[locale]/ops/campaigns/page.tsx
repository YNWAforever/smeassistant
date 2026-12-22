import type { Metadata } from "next";

import { OpsNav } from "@/components/ops/ops-nav";
import { requireOperator } from "@/lib/auth/operator";
import { readCampaignReliability, type CampaignReliability } from "@/lib/repositories/campaign-reliability";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Campaign reliability", robots: { index: false, follow: false } };

const integer = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });
const usd = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 6 });

function CampaignMetrics({ data }: { data: CampaignReliability }) {
  const metrics = [
    ["Runs", integer.format(data.runs)],
    ["Provider attempts", integer.format(data.providerAttempts)],
    ["Unconfirmed reservations", integer.format(data.unconfirmedReservations)],
    ["Length correction attempts", integer.format(data.correctionAttempts)],
    ["Length matched", integer.format(data.correctedRuns)],
    ["Failed runs", integer.format(data.failedRuns)],
    ["Runs with outstanding usage", integer.format(data.outstandingUsageRuns)],
    ["p95 run latency", data.p95LatencyMs === null ? "—" : `${integer.format(data.p95LatencyMs)} ms`],
    ["Estimated cost (complete, USD)", data.completeCostUsd === null ? "—" : usd.format(data.completeCostUsd)],
    ["Estimated cost (partial, USD)", data.partialCostUsd === null ? "—" : usd.format(data.partialCostUsd)],
    ["Runs without complete cost estimates", integer.format(data.runsWithoutCompleteCost)],
  ];

  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-[var(--border)] pt-4 sm:grid-cols-3 lg:grid-cols-5">
      {metrics.map(([label, value]) => (
        <div key={label}>
          <dt className="text-sm text-[var(--ink-3)]">{label}</dt>
          <dd className="font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export default async function OpsCampaignsPage({ params }: { params: Promise<{ locale: string }> }) {
  await requireOperator();
  const { locale } = await params;
  let data: CampaignReliability | null = null;
  try {
    data = await readCampaignReliability();
  } catch {
    console.error("[ops] campaign_metrics_unavailable");
  }

  return (
    <div className="settings-page">
      <OpsNav locale={locale} current="campaigns" />
      <h1>Campaign reliability</h1>
      {data === null && <p className="limitation-note" role="alert">Campaign metrics could not be loaded.</p>}
      {data?.runs === 0 && <p role="status">No campaign runs yet.</p>}
      {data && data.runs > 0 && <CampaignMetrics data={data} />}
    </div>
  );
}
