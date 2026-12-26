import { getMarketCtas, type Market } from "@sme-scanner/region";

// Type-only: erased at compile time, so this stays free of the runtime cycle
// with `lib/workspace/entitlement.ts` that `contract.ts` already avoids.
import type { WorkspaceTier } from "@/lib/workspace/entitlement";
import { COMMERCIAL_CONTRACT } from "@/lib/commercial/contract";
import { billingAvailability } from "@/lib/commercial/availability";
import { t } from "@/lib/i18n";

/**
 * No `import "server-only"` here (design spec §3, Task 4 brief): this module
 * is imported by the client `components/landing-page.tsx` for `allowanceText`
 * and the `PublicBilling` type. `publicBilling()` itself reads `process.env`
 * and must only ever be called from server-rendered route files.
 */

/**
 * The allowance line a public price card shows, read from the one commercial
 * contract (`COMMERCIAL_CONTRACT.tiers[tier].deliveryAllowance`) instead of a
 * second hard-coded number. `null` (paid, today) reads as unlimited.
 */
export function allowanceText(locale: string, tier: WorkspaceTier): string {
  const allowance = COMMERCIAL_CONTRACT.tiers[tier].deliveryAllowance;
  return allowance === null
    ? t(locale, "commercial.unlimitedLine")
    : t(locale, "commercial.allowanceLine", { count: allowance });
}

/**
 * Only a market-appropriate, server-configured public destination is safe to
 * render as a sales contact. Reject arbitrary URLs, credentials and
 * other markets' channels before the href reaches a page prop.
 */
export function validatedContactHref(market: Market, value: string | null | undefined): string | null {
  const href = value?.trim();
  if (!href || href.length > 2048 || /[\s\u0000-\u001f]/.test(href)) return null;
  if (market === "hk") {
    if (/^tel:\+852\d{8,10}$/.test(href)) return href;
  } else if (/^tel:\+886\d{8,10}$/.test(href)) {
    return href;
  }
  if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(href)) return href;
  try {
    const url = new URL(href);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (market === "hk") {
      return url.hostname === "wa.me" && /^\/\d{8,15}$/.test(url.pathname) && !url.search && !url.hash
        ? url.href : null;
    }
    return (url.hostname === "line.me" || url.hostname === "www.line.me") ? url.href : null;
  } catch {
    return null;
  }
}

/** The market's first configured contact channel, or null when none is approved. */
export function contactHrefFor(market: Market): string | null {
  return validatedContactHref(market, getMarketCtas(market)[0]?.href);
}

export type ContactGate = "ready" | "blocked";

export interface PublicBilling {
  open: boolean;
  contactHref: Record<Market, string | null>;
  contactGate: Record<Market, ContactGate>;
}

/**
 * Server-only entry point: the one read of `billingAvailability()` and the
 * per-market contact channels that the public pricing and landing pages need
 * to render honestly while billing stays closed. Route files call this and
 * pass the result down as a prop; it must never run in client code.
 */
export function publicBilling(): PublicBilling {
  const contactHref = { hk: contactHrefFor("hk"), tw: contactHrefFor("tw") };
  return {
    open: billingAvailability().open,
    contactHref,
    contactGate: {
      hk: contactHref.hk ? "ready" : "blocked",
      tw: contactHref.tw ? "ready" : "blocked",
    },
  };
}
