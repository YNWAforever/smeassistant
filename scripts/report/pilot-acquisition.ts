import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { PilotReport } from "./pilot-queries";
import { ReportError } from "./value";
import { parseZonedTimestamp } from "./week";

const sources = ["direct", "partner", "unknown"] as const;
const count = z.number().int().safe().nonnegative().nullish();
const amount = z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER).nullish();
const costs = z.object({
  spendHkd: amount,
  partnerFeesHkd: amount,
  recruitmentMinutes: amount,
  onboardingMinutes: amount,
  hourlyRateHkd: amount,
  sourceRef: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/).nullish(),
}).strict();
const channel = costs.extend({
  source: z.enum(sources),
  invited: count,
  accepted: count,
  verified: count,
  verificationFailures: count,
  observationMinutes: amount,
  costsMatchSelectedGroup: z.boolean().nullish(),
  selectedCosts: costs.nullish(),
}).strict();
const inputSchema = z.object({
  cohort: z.string(), asOf: z.string(), market: z.literal("hk"), currency: z.literal("HKD"),
  channels: z.array(channel).max(sources.length),
}).strict();
type Input = z.infer<typeof inputSchema>;

export function parseAcquisition(text: string, config: { cohort: string; asOf: string }) {
  let input: Input;
  try {
    input = inputSchema.parse(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    throw new ReportError("acquisition_format");
  }
  const cutoff = parseZonedTimestamp(input.asOf, 6);
  if (!cutoff || cutoff !== config.asOf || input.cohort !== config.cohort) throw new ReportError("acquisition_scope");
  if (new Set(input.channels.map(row => row.source)).size !== input.channels.length) throw new ReportError("acquisition_format");
  for (const row of input.channels) {
    if (row.selectedCosts && row.costsMatchSelectedGroup === true) throw new ReportError("acquisition_format");
    if ((row.accepted != null && row.invited != null && row.accepted > row.invited) ||
        (row.verified != null && row.accepted != null && row.verified > row.accepted) ||
        (row.verified != null && row.invited != null && row.verified > row.invited)) throw new ReportError("acquisition_format");
  }
  return { ...input, asOf: cutoff, sha256: createHash("sha256").update(text).digest("hex") };
}

export async function readAcquisition(path: string, config: { cohort: string; asOf: string }) {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new ReportError("acquisition_file");
  }
  return parseAcquisition(text, config);
}

interface Metric { value: number | null; reason: string | null }
const unavailable = (reason: string): Metric => ({ value: null, reason });
const measured = (value: number): Metric => ({ value, reason: null });

type AcquisitionGate = Pick<PilotReport["gate"], "byAcquisitionSource" | "decision">;

function channelMetrics(row: z.infer<typeof channel>, gate: AcquisitionGate, selected: number, repeats: number) {
  const minutes = row.recruitmentMinutes != null && row.onboardingMinutes != null ? row.recruitmentMinutes + row.onboardingMinutes : null;
  function perVerified(): Metric {
    if (!row.sourceRef) return unavailable("missing source reference");
    if (row.verified == null || minutes == null) return unavailable("missing verified count or staff time");
    if (row.verified === 0) return unavailable("zero verified owners");
    return measured(minutes / row.verified);
  }
  function perRepeat() {
    const missing = (reason: string) => ({ staffMinutesPerRepeat: unavailable(reason), costHkdPerRepeat: unavailable(reason) });
    if (gate.decision === "pending") return missing("first 100 still pending");
    if (!repeats) return missing("zero qualifying repeats");
    const matched = row.selectedCosts ?? (row.costsMatchSelectedGroup ? row : null);
    if (!matched?.sourceRef || (row.verified != null && row.verified < selected)) {
      return missing("costs unverified for the selected group and period");
    }
    const { recruitmentMinutes, onboardingMinutes, spendHkd, partnerFeesHkd, hourlyRateHkd } = matched;
    if (recruitmentMinutes == null || onboardingMinutes == null) {
      return { staffMinutesPerRepeat: unavailable("missing staff time"), costHkdPerRepeat: unavailable("missing cost or staff time") };
    }
    const matchedMinutes = recruitmentMinutes + onboardingMinutes;
    const costHkdPerRepeat = spendHkd == null || partnerFeesHkd == null || hourlyRateHkd == null
      ? unavailable("missing cost or staff time")
      : measured((spendHkd + partnerFeesHkd + matchedMinutes * hourlyRateHkd / 60) / repeats);
    return { staffMinutesPerRepeat: measured(matchedMinutes / repeats), costHkdPerRepeat };
  }
  return { staffMinutesPerVerified: perVerified(), ...perRepeat() };
}

export function acquisitionReview(input: ReturnType<typeof parseAcquisition>, gate: AcquisitionGate) {
  return {
    market: input.market, currency: input.currency, asOf: input.asOf, sha256: input.sha256,
    channels: gate.byAcquisitionSource.map(outcome => {
      const source = sources.find(key => key === outcome.key);
      if (!source) throw new ReportError("acquisition_scope");
      const row = input.channels.find(item => item.source === source) ?? { source };
      return { ...row, selected: outcome.enrolled, firstDeliveries: outcome.firstCompletionOwner, qualifyingRepeats: outcome.twoQualifyingDeliveries,
        ...channelMetrics(row, gate, outcome.enrolled, outcome.twoQualifyingDeliveries) };
    }),
  };
}
export type AcquisitionReview = ReturnType<typeof acquisitionReview>;

export function acquisitionLines(review: AcquisitionReview): string[] {
  const show = (value: number | null | undefined) => value ?? "unavailable";
  const metric = ({ value, reason }: Metric) => value == null ? `unavailable (${reason})` : value.toFixed(2);
  return ["", "HONG KONG ACQUISITION AND STAFF TIME", ...review.channels.flatMap(row => [
    `  ${row.source} · source ${row.sourceRef ?? "unavailable"} · whole-group costs match selected group ${row.costsMatchSelectedGroup ?? "unknown"}`,
    `    Invited ${show(row.invited)}, accepted ${show(row.accepted)}, verified ${show(row.verified)}, verification failures ${show(row.verificationFailures)}`,
    `    HKD spend ${show(row.spendHkd)}, partner fees ${show(row.partnerFeesHkd)}, hourly labour ${show(row.hourlyRateHkd)}`,
    `    Minutes for recruitment and verification ${show(row.recruitmentMinutes)}, onboarding and follow-up ${show(row.onboardingMinutes)}, observation ${show(row.observationMinutes)}`,
    ...(row.selectedCosts ? [
      `    Selected-group allocation ${row.selectedCosts.sourceRef ?? "unavailable"}`,
      `      HKD spend ${show(row.selectedCosts.spendHkd)}, partner fees ${show(row.selectedCosts.partnerFeesHkd)}, hourly labour ${show(row.selectedCosts.hourlyRateHkd)}`,
      `      Minutes for recruitment ${show(row.selectedCosts.recruitmentMinutes)}, onboarding ${show(row.selectedCosts.onboardingMinutes)}`,
    ] : []),
    `    Selected ${row.selected}, first deliveries ${row.firstDeliveries}, qualifying repeats ${row.qualifyingRepeats}`,
    `    Staff minutes per verified owner ${metric(row.staffMinutesPerVerified)}. HKD per qualifying repeat ${metric(row.costHkdPerRepeat)}.`,
    `    Staff minutes per qualifying repeat ${metric(row.staffMinutesPerRepeat)}.`,
  ])];
}
