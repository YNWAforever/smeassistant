import { expect, it } from "vitest";
import { pilotMerchant } from "./pilot-merchant";

const complete = {
  PILOT_MERCHANT_NAME: "測試茶餐廳",
  PILOT_MERCHANT_INDUSTRY: "餐飲",
  PILOT_MERCHANT_DISTRICT: "灣仔區",
  PILOT_MERCHANT_OWNER_EMAIL: "Owner@Example.test",
  PILOT_MERCHANT_CONSENT: "店主於 2026-12-10 書面同意",
};

it("accepts a complete definition and normalises the stored forms", () => {
  expect(pilotMerchant(complete)).toEqual({
    name: "測試茶餐廳",
    industry: "餐飲",
    district: "灣仔區",
    ownerEmail: "owner@example.test",
    consent: "店主於 2026-12-10 書面同意",
  });
});

it.each(Object.keys(complete))("disables the page when %s is missing", (key) => {
  expect(pilotMerchant({ ...complete, [key]: undefined })).toBeNull();
  expect(pilotMerchant({ ...complete, [key]: "   " })).toBeNull();
});

it("rejects values outside the HK taxonomy", () => {
  expect(pilotMerchant({ ...complete, PILOT_MERCHANT_INDUSTRY: "航空" })).toBeNull();
  expect(pilotMerchant({ ...complete, PILOT_MERCHANT_DISTRICT: "Mars" })).toBeNull();
});

it("rejects a malformed owner address, control characters and over-long text", () => {
  expect(pilotMerchant({ ...complete, PILOT_MERCHANT_OWNER_EMAIL: "not-an-address" })).toBeNull();
  expect(pilotMerchant({ ...complete, PILOT_MERCHANT_NAME: "茶\n餐廳" })).toBeNull();
  expect(pilotMerchant({ ...complete, PILOT_MERCHANT_CONSENT: "x".repeat(201) })).toBeNull();
});

it("accepts the English district label and industry label", () => {
  expect(pilotMerchant({ ...complete, PILOT_MERCHANT_DISTRICT: "Wan Chai", PILOT_MERCHANT_INDUSTRY: "零售 Retail" })).toMatchObject({ district: "灣仔區", industry: "零售" });
});
