import { mcpCopy } from "@/lib/copy-mcp";
import { getBrand } from "@/lib/workspace/brand";

import { assertNoPrivateFields, type McpFact, type McpToolResult } from "../facts";
import { toolPrologue, type McpAuthOk, type McpToolInput } from "../scope";
import { dated, withDemo } from "./shared";

const OPENING_HOURS_KEY = "opening_hours";
const BOOKING_KEY = "booking_contact";
const ADDRESS_KEY = "address";

/** Spec: contact identifiers are never returned. Reuses the result guard's email/phone rules on one value. */
function isContactIdentifier(value: string): boolean {
  try {
    assertNoPrivateFields({ facts: [], links: [], note: value });
    return false;
  } catch {
    return true;
  }
}

/**
 * `shop_facts` (spec §5.1): the shop profile the owner confirmed, from the current saved brand
 * revision only. Owner-entered text is the owner's own words, so it is not marked untrusted. A saved
 * value that is itself a phone number or email address (for example a booking phone) is left out and
 * replaced by a "kept private" fact, because contact identifiers are never returned.
 */
export async function shopFacts(auth: McpAuthOk, input: McpToolInput): Promise<McpToolResult | { error: string }> {
  const prologue = await toolPrologue(auth, input);
  if (!prologue.ok) return { error: prologue.error };
  const { scope, links } = prologue;
  const { ctx, location, locale } = scope;
  const t = mcpCopy[locale].tools;
  const s = t.shop;

  const brand = await getBrand(ctx.workspace.id);
  const saved = Boolean(brand.updatedAt);
  const now = new Date().toISOString();

  const record = (label: string, value: string): McpFact => ({ label, value, source: t.sources.shopRecord, observed_at: now, fact_type: "Observed" });
  const identity: McpFact[] = [
    record(s.businessName, ctx.workspace.name),
    record(s.location, location.name),
    ...(location.district ?? ctx.workspace.district ? [record(s.district, (location.district ?? ctx.workspace.district) as string)] : []),
    ...(location.address ? [record(s.address, location.address)] : []),
  ].filter((fact) => !isContactIdentifier(fact.value));

  const profile = (label: string, value: string | null): McpFact => {
    if (!saved || value === null || !value.trim()) return { label, value: s.notInProfile, source: t.sources.shopProfile, observed_at: null, fact_type: "Unknown" };
    return { label, value, source: t.sources.shopProfile, ...dated(brand.updatedAt, "Observed") };
  };
  const list = (items: string[]) => {
    const shown = items.filter((item) => !isContactIdentifier(item));
    return shown.length ? shown.join("; ") : null;
  };
  const withheld = (label: string): McpFact => ({ label, value: s.contactWithheld, source: t.sources.shopProfile, ...dated(brand.updatedAt, "Observed"), limitation: s.contactWithheldLimitation });
  const requiredFact = (label: string, key: string): McpFact => {
    const value = saved ? brand.facts[key] : undefined;
    return value && isContactIdentifier(value) ? withheld(label) : profile(label, value ?? null);
  };

  // The profile is workspace-wide. An operating fact tagged to another location (facts.location_id,
  // an internal key that is itself never output) does not describe this one.
  const taggedElsewhere = saved && typeof brand.facts.location_id === "string" && brand.facts.location_id !== location.id;
  const operating = (label: string, key: string): McpFact => (taggedElsewhere ? profile(label, null) : requiredFact(label, key));

  // Only owner-facing fact keys are emitted, each with a copy label; every other key (location_id,
  // phone, saved FAQ answers, anything internal) is left out. A phone/email value is withheld, never shown.
  const brandFacts: McpFact[] = [
    profile(s.voice, saved && brand.voiceConfigured ? s.voices[brand.voice] : null),
    profile(s.claims, list(brand.approvedClaims)),
    profile(s.terms, list(brand.prohibitedTerms)),
    profile(s.languages, saved && brand.languages.length ? brand.languages.map((language) => s.languageNames[language]).join(", ") : null),
    operating(s.openingHours, OPENING_HOURS_KEY),
    operating(s.bookingContact, BOOKING_KEY),
    operating(s.profileAddress, ADDRESS_KEY),
  ];
  const wholeBusiness = ctx.locations.length > 1;
  const scoped = wholeBusiness
    ? brandFacts.map((fact) => ({ ...fact, limitation: fact.limitation ? `${fact.limitation} ${s.wholeBusiness}` : s.wholeBusiness }))
    : brandFacts;

  const facts: McpFact[] = [...identity, ...scoped];
  return withDemo(ctx, location.id, { facts, links: [{ label: t.links.business, href: links.owner("business/profile") }] });
}
