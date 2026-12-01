import { describe, expect, it } from "vitest";
import { acquisitionReview, parseAcquisition } from "../scripts/report/pilot-acquisition";

const config = { cohort: "hk-pilot", asOf: "2026-11-20T00:00:00.000001Z" };
const direct = { source: "direct", invited: 42, accepted: 16, verified: 12, verificationFailures: 4,
  recruitmentMinutes: 84, onboardingMinutes: 36, observationMinutes: 90, spendHkd: 80,
  partnerFeesHkd: 0, hourlyRateHkd: 120, costsMatchSelectedGroup: true, sourceRef: "HK-OPS-07" };
const file = { ...config, market: "hk", currency: "HKD", channels: [direct] };
const byAcquisitionSource = [
  { key: "direct", enrolled: 12, firstCompletionOwner: 9, twoQualifyingDeliveries: 4, unknownHistory: 0 },
  { key: "partner", enrolled: 84, firstCompletionOwner: 67, twoQualifyingDeliveries: 39, unknownHistory: 0 },
  { key: "unknown", enrolled: 4, firstCompletionOwner: 1, twoQualifyingDeliveries: 0, unknownHistory: 0 },
];
function review(input: unknown, decision: "met" | "pending" = "met") {
  return acquisitionReview(parseAcquisition(JSON.stringify(input), config), { byAcquisitionSource, decision });
}

describe("acquisition review", () => {
  it("reconciles source outcomes, includes pre-enrolment effort and excludes observation time", () => {
    const result = review(file);
    expect(result.channels[0]).toMatchObject({ invited: 42, verified: 12, selected: 12, firstDeliveries: 9, qualifyingRepeats: 4,
      staffMinutesPerVerified: { value: 10, reason: null }, costHkdPerRepeat: { value: 80, reason: null } });
    expect(result.channels.reduce((sum, row) => sum + row.selected, 0)).toBe(100);
    expect(result.channels.reduce((sum, row) => sum + row.qualifyingRepeats, 0)).toBe(43);
    expect(result.channels[2]).toMatchObject({ source: "unknown", selected: 4, costHkdPerRepeat: { value: null, reason: "zero qualifying repeats" } });
    expect(review(file, "pending").channels[0].costHkdPerRepeat).toEqual({ value: null, reason: "first 100 still pending" });
  });

  it.each([
    [{ spendHkd: null }, "missing cost or staff time"], [{ onboardingMinutes: undefined }, "missing cost or staff time"],
    [{ costsMatchSelectedGroup: false }, "costs unverified for the selected group and period"],
    [{ verified: 10 }, "costs unverified for the selected group and period"],
    [{ sourceRef: null }, "costs unverified for the selected group and period"],
  ])("keeps a cost unavailable for %j", (replacement, reason) => {
    expect(review({ ...file, channels: [{ ...direct, ...replacement }] }).channels[0].costHkdPerRepeat).toEqual({ value: null, reason });
  });

  it("uses only the allocated costs for repeats and the full recruitment effort for verified owners", () => {
    const row = { ...direct, verified: 15, costsMatchSelectedGroup: false, selectedCosts: { sourceRef: "subset-12",
      recruitmentMinutes: 30, onboardingMinutes: 12, spendHkd: 20, partnerFeesHkd: 8, hourlyRateHkd: 120 } };
    expect(review({ ...file, channels: [row] }).channels[0]).toMatchObject({
      staffMinutesPerVerified: { value: 8 }, costHkdPerRepeat: { value: 28 } });
    expect(review({ ...file, channels: [{ ...row, selectedCosts: { ...row.selectedCosts, spendHkd: null } }] })
      .channels[0].costHkdPerRepeat.value).toBeNull();
    expect(() => review({ ...file, channels: [{ ...row, costsMatchSelectedGroup: true }] })).toThrow("acquisition_format");
  });

  it("uses matched staff minutes for returns even when the hourly rate is unavailable", () => {
    const allocated = { ...file, channels: [{ ...direct, costsMatchSelectedGroup: false,
      selectedCosts: { recruitmentMinutes: 30, onboardingMinutes: 12, sourceRef: "subset-12" } }] };
    expect(review(allocated).channels[0]).toMatchObject({
      staffMinutesPerVerified: { value: 10 }, staffMinutesPerRepeat: { value: 10.5 }, costHkdPerRepeat: { value: null } });
    expect(review(file).channels[0].staffMinutesPerRepeat).toEqual({ value: 30, reason: null });
    expect(review({ ...file, channels: [{ ...direct, recruitmentMinutes: 0, onboardingMinutes: 0 }] })
      .channels[0].staffMinutesPerRepeat.value).toBe(0);
  });

  it("withholds minutes per return if the gate, denominator or matched time is unavailable", () => {
    expect(review(file, "pending").channels[0].staffMinutesPerRepeat.reason).toBe("first 100 still pending");
    expect(review(file).channels[2].staffMinutesPerRepeat.reason).toBe("zero qualifying repeats");
    for (const patch of [{ sourceRef: null }, { costsMatchSelectedGroup: false }, { verified: 10 }]) {
      expect(review({ ...file, channels: [{ ...direct, ...patch }] }).channels[0].staffMinutesPerRepeat.value).toBeNull();
    }
    expect(review({ ...file, channels: [{ ...direct, onboardingMinutes: null }] }).channels[0].staffMinutesPerRepeat)
      .toEqual({ value: null, reason: "missing staff time" });
  });

  it("accepts UTF-8 with a byte order mark and fingerprints the original input", () => {
    const plain = JSON.stringify(file);
    expect(parseAcquisition("\uFEFF" + plain, config).sha256).not.toBe(parseAcquisition(plain, config).sha256);
  });

  it("distinguishes a known zero cost from a zero denominator", () => {
    const input = { ...file, channels: [{ ...direct, spendHkd: 0, hourlyRateHkd: 0 }, { ...direct, source: "unknown", verified: 0 }] };
    const result = review(input);
    expect(result.channels[0].costHkdPerRepeat.value).toBe(0);
    expect(result.channels[2].staffMinutesPerVerified).toEqual({ value: null, reason: "zero verified owners" });
  });

  it.each([{ cohort: "other" }, { asOf: "2026-11-20T00:00:00Z" }, { currency: "TWD" },
    { channels: [direct, direct] }, { channels: [{ ...direct, invited: 0 }] }, { channels: [{ ...direct, email: "private" }] }])(
    "rejects a mismatched or invalid input", patch => expect(() => review({ ...file, ...patch })).toThrow(),
  );
  it("matches equivalent offset timestamps at microsecond precision", () => {
    expect(review({ ...file, asOf: "2026-11-20T08:00:00.000001+08:00" }).asOf).toBe(config.asOf);
  });
});
