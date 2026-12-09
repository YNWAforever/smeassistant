import { DISTRICTS_HK, INDUSTRIES_HK } from "@sme-scanner/region";

/**
 * The single merchant the scoped staff assignment page may create is deploy
 * configuration, never request input: the page shows what will be created and
 * the owner address that becomes its accepted owner on first verified sign-in.
 */
export interface PilotMerchant {
  name: string;
  /** Canonical industry value, matching the scoring benchmark keys. */
  industry: string;
  /** Canonical district, stored in the same form the report taxonomy reads back. */
  district: string;
  ownerEmail: string;
  /** Who agreed, when and how. Recorded with the assignment, never inferred. */
  consent: string;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

function clean(value: string | undefined, max: number): string | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed.length > max || CONTROL.test(trimmed)) return null;
  return trimmed;
}

/** Every field is required and validated; an incomplete definition disables the page. */
export function pilotMerchant(env: Record<string, string | undefined> = process.env): PilotMerchant | null {
  const name = clean(env.PILOT_MERCHANT_NAME, 60);
  const consent = clean(env.PILOT_MERCHANT_CONSENT, 200);
  const rawEmail = clean(env.PILOT_MERCHANT_OWNER_EMAIL, 254);
  const ownerEmail = rawEmail && EMAIL.test(rawEmail) ? rawEmail.toLowerCase() : null;
  const industryRow = INDUSTRIES_HK.find((row) => [row.value, row.label, row.labelEn].includes(clean(env.PILOT_MERCHANT_INDUSTRY, 40) ?? ""));
  const districtRow = DISTRICTS_HK.find((row) => [row.zh, row.en].includes(clean(env.PILOT_MERCHANT_DISTRICT, 40) ?? ""));
  if (!name || !consent || !ownerEmail || !industryRow || !districtRow) return null;
  return { name, industry: industryRow.value, district: districtRow.zh, ownerEmail, consent };
}
