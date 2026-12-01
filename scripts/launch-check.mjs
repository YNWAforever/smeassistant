// Public reachability and negative-boundary checks only. Never sends credentials,
// valid scan inputs, valid email inputs or signed payment events.
// Usage: node scripts/launch-check.mjs --origin https://host
//   [--canonical-origin https://expected-host] [--claim-flag on|off] [--expect-closed-billing]
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import zhHkMessages from "../lib/messages/zh-HK.json" with { type: "json" };

const LOCALES = ["zh-HK", "en", "zh-TW"];
const SITEMAP_NAMESPACE = "http://www.sitemaps.org/schemas/sitemap/0.9";
const PRIVATE_LOCALE_PATHS = new Set(["owner", "r", "unlock", "scanning"]);
const verdict = (ok, detail) => ({ ok, status: ok ? "passed" : "failed", detail });

// Use the existing dev dependency as a parser only: scripts and resource
// fetching remain disabled. Inert template/raw-text content is not metadata.
function tags(body, name) {
  const dom = new JSDOM(body);
  try {
    const document = dom.window.document;
    const nodes = name === "html" ? [document.documentElement] : [...document.head.querySelectorAll("link")];
    return nodes.map((node) => Object.fromEntries([...node.attributes].map((attr) => [attr.name.toLowerCase(), attr.value])));
  } finally { dom.window.close(); }
}

function hasRelation(tag, relation) {
  return tag.rel?.toLowerCase().split(/[\t\n\f\r ]+/).includes(relation);
}

function sitemapLocations(body) {
  let dom;
  try {
    dom = new JSDOM(body, { contentType: "text/xml" });
    const root = dom.window.document.documentElement;
    if (root.localName !== "urlset" || root.namespaceURI !== SITEMAP_NAMESPACE) return null;
    const locations = [];
    for (const entry of root.children) {
      if (entry.localName !== "url" || entry.namespaceURI !== SITEMAP_NAMESPACE) return null;
      const locs = [...entry.children].filter((node) => node.localName === "loc" && node.namespaceURI === SITEMAP_NAMESPACE);
      if (locs.length !== 1 || locs[0].children.length) return null;
      locations.push(locs[0].textContent.trim());
    }
    return locations;
  } catch { return null; }
  finally { dom?.window.close(); }
}

function checkSitemap(response, origin) {
  if (response.status !== 200) return verdict(false, `${response.status} — expected 200`);
  const locations = sitemapLocations(response.body);
  if (!locations) return verdict(false, "expected sitemap XML with one location per entry");
  const seen = new Set();
  for (const location of locations) {
    try {
      const url = new URL(location);
      const [, locale, section] = decodeURIComponent(url.pathname).split("/");
      if (url.href !== `${origin}${url.pathname}` ||
          !LOCALES.includes(locale) || PRIVATE_LOCALE_PATHS.has(section)) {
        return verdict(false, "sitemap contains a non-public locale URL or a different origin");
      }
      if (seen.has(url.href)) return verdict(false, "sitemap contains duplicate locations");
      seen.add(url.href);
    } catch { return verdict(false, "sitemap contains an invalid URL"); }
  }
  const missing = LOCALES.filter((locale) => !seen.has(`${origin}/${locale}`));
  return verdict(missing.length === 0, missing.length ? `missing ${missing.join(", ")} on ${origin}` : `all ${seen.size} public locale URLs match expected origin`);
}

function checkRobots(response, origin) {
  if (response.status !== 200) return verdict(false, `${response.status} — expected 200`);
  let agents = [];
  let hasRules = false;
  let ownerDisallowed = false;
  const sitemaps = [];
  for (const line of response.body.split(/\r?\n/)) {
    const directive = /^([^:]+):\s*(.*)$/.exec(line.split("#", 1)[0].trim());
    if (!directive) continue;
    const [, key, value] = directive;
    switch (key.trim().toLowerCase()) {
      case "user-agent":
        if (hasRules) agents = [];
        agents.push(value);
        hasRules = false;
        break;
      case "disallow":
        if (agents.includes("*") && value === "/*/owner/") ownerDisallowed = true;
        hasRules = true;
        break;
      case "allow":
        hasRules = true;
        break;
      case "sitemap":
        sitemaps.push(value);
        break;
    }
  }
  const ok = ownerDisallowed && sitemaps.length === 1 && sitemaps[0] === `${origin}/sitemap.xml`;
  return verdict(ok, ok ? "wildcard group excludes owner routes and sitemap matches expected origin" : "expected a wildcard owner exclusion and one canonical sitemap URL");
}

function rejection(status, error, detail) {
  return (response) => {
    let received;
    try {
      const actualError = JSON.parse(response.body)?.error;
      if (actualError === error) {
        if (response.status === status) return verdict(true, detail);
        received = "the expected JSON error with a different status";
      } else {
        received = typeof actualError === "string" ? "a different JSON error" : "JSON without an error string";
      }
    } catch {
      const mediaType = response.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
      if (!response.body.trim()) received = "an empty response";
      else if (mediaType === "text/html") received = "an HTML response";
      else if (mediaType === "application/json" || mediaType?.endsWith("+json")) received = "malformed JSON";
      else received = "a non-JSON response";
    }
    // The diagnostic labels describe the response without printing its contents.
    return verdict(false, `${response.status} — expected ${status} ${error}; received ${received}`);
  };
}

function checkClosedBilling(response, origin) {
  if (response.status !== 200) return verdict(false, `${response.status} — expected 200`);
  const dom = new JSDOM(response.body);
  try {
    const { document } = dom.window;
    document.querySelectorAll("script, style, template, [hidden], [aria-hidden='true']").forEach((node) => node.remove());
    const pricing = document.querySelector("main.pricing-page");
    if (!pricing) return verdict(false, "pricing content missing");
    const closedLabel = zhHkMessages.commercial.notOpen;
    const growth = pricing.querySelector(".pricing-featured .limitation-note");
    const faq = pricing.querySelector(".pricing-faq > :last-child > p");
    if (growth?.textContent.trim() !== closedLabel || faq?.textContent.trim() !== closedLabel) {
      return verdict(false, "Growth card or subscription FAQ is missing the closed message");
    }
    const signup = [...pricing.querySelectorAll("a[href]")].some((link) => {
      try {
        const url = new URL(link.getAttribute("href"), origin);
        return url.searchParams.getAll("plan").includes("growth") || ["checkout.stripe.com", "buy.stripe.com"].includes(url.hostname);
      } catch { return false; }
    });
    return verdict(!signup, signup ? "Growth signup or checkout link is present" : "Growth card and FAQ show closed billing with no signup link");
  } finally { dom.window.close(); }
}

export function buildProbes(origin, { claimFlagOn = false, canonicalOrigin = origin, expectClosedBilling = false } = {}) {
  return [
    ...LOCALES.map((locale) => ({
      name: `locale page ${locale}`, category: "public reachability", method: "GET", path: `/${locale}`,
      check: (r) => {
        const ok = r.status === 200 && tags(r.body, "html").some((tag) => tag.lang?.toLowerCase() === locale.toLowerCase());
        return verdict(ok, ok ? `200, lang ${locale}` : `${r.status} — expected 200 and html lang ${locale}`);
      },
    })),
    {
      name: "canonical URL", category: "public metadata", method: "GET", path: "/zh-HK/pricing",
      check: (r, expected = canonicalOrigin) => {
        const links = tags(r.body, "link").filter((tag) => hasRelation(tag, "canonical"));
        const ok = r.status === 200 && links.length === 1 && links[0].href === `${expected}/zh-HK/pricing`;
        return verdict(ok, ok ? "canonical matches expected origin and path" : `${r.status} — missing or wrong canonical URL on ${expected}`);
      },
    },
    {
      name: "hreflang alternates", category: "public metadata", method: "GET", path: "/zh-HK/pricing",
      check: (r, expected = canonicalOrigin) => {
        const links = tags(r.body, "link").filter((tag) => hasRelation(tag, "alternate"));
        const missing = [...LOCALES, "x-default"].filter((locale) => {
          const matches = links.filter((tag) => tag.hreflang?.toLowerCase() === locale.toLowerCase());
          return matches.length !== 1 || matches[0].href !== `${expected}/${locale === "x-default" ? "zh-HK" : locale}/pricing`;
        });
        return verdict(r.status === 200 && missing.length === 0, r.status !== 200 ? `${r.status} — expected 200` : missing.length ? `missing or wrong ${missing.join(", ")} on ${expected}` : "all four alternates match expected origin and paths");
      },
    },
    ...(expectClosedBilling ? [{
      name: "closed Growth billing", category: "public pricing", method: "GET", path: "/zh-HK/pricing",
      check: (response) => checkClosedBilling(response, origin),
    }] : []),
    {
      name: "robots.txt", category: "public metadata", method: "GET", path: "/robots.txt",
      check: (response, expected = canonicalOrigin) => checkRobots(response, expected),
    },
    {
      name: "sitemap.xml", category: "public metadata", method: "GET", path: "/sitemap.xml",
      check: (response, expected = canonicalOrigin) => checkSitemap(response, expected),
    },
    {
      name: "magic-link input rejection", category: "request validation", method: "POST", path: "/api/owner/magic-link", body: {},
      check: rejection(400, "invalid_email", "empty email rejected; email delivery and redemption not tested"),
    },
    {
      name: "google claim start", category: "authentication boundary", method: "GET", path: "/api/oauth/google/claim/start?slug=launchcheck",
      check: (r) => r.status === 503
        ? verdict(false, "503 — claim configuration unavailable")
        : claimFlagOn
          ? rejection(401, "unauthenticated", "anonymous request rejected; OAuth consent and callback not tested")(r)
          : rejection(404, "not_found", "claim route hidden with flag off; OAuth not tested")(r),
    },
    {
      name: "stripe unsigned signature rejection", category: "signature rejection", method: "POST", path: "/api/webhooks/stripe", body: {},
      check: rejection(400, "Missing stripe-signature header", "missing signature rejected; signed delivery and entitlements not tested"),
    },
    {
      name: "cron dispatch rejection", category: "cron boundary", method: "POST", path: "/api/cron/dispatch", body: {},
      check: rejection(401, "unauthorized", "unsigned cron request rejected; the scheduled pass, weekly mail and deliveries were not exercised"),
    },
    {
      name: "member mail preference rejection", category: "authentication boundary", method: "PATCH",
      path: "/api/workspaces/00000000-0000-4000-8000-000000000000/my-mail-preferences", body: {},
      check: rejection(401, "unauthenticated", "anonymous mail-preference write rejected; the member switch and weekly opt-in were not exercised"),
    },
    {
      name: "scan invalid-market rejection", category: "request validation", method: "POST", path: "/api/scan/start",
      body: { business_name: "launch-check", market: "XX", manual_entry: true },
      check: rejection(400, "market must be HK or TW", "invalid market rejected; fixture mode and scan execution not tested"),
    },
  ];
}

export function evaluate(probe, response, origin) {
  if (response.status === 429) return { ok: false, status: "blocked", detail: "429 — rate limit observed; intended check not reached" };
  return probe.check(response, origin);
}

// For a separately authorized authenticated test with an approved job/session.
// This evaluator does not send a request and is never part of the public CLI.
export function evaluateAuthenticatedClaimRedirect(response) {
  let target;
  try { target = new URL(response.headers.location ?? ""); } catch { /* invalid redirect */ }
  const ok = [302, 307].includes(response.status) && target?.origin === "https://accounts.google.com" &&
    !target.username && !target.password && target.pathname === "/o/oauth2/v2/auth";
  return verdict(ok, ok ? "app constructed a Google consent redirect; registration, consent and ownership not verified" : `${response.status} — expected an authenticated Google consent redirect`);
}

function parseOrigin(value, option) {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error();
    return url.origin;
  } catch { throw new Error(`${option} requires a bare http(s) origin without credentials, path, query or fragment`); }
}

export function parseArgs(argv) {
  const args = { origin: "", canonicalOrigin: "", claimFlagOn: false, expectClosedBilling: false };
  for (let i = 0; i < argv.length; i++) {
    const option = argv[i];
    if (option === "--expect-closed-billing") {
      args.expectClosedBilling = true;
      continue;
    }
    const value = argv[++i];
    if (option === "--origin") args.origin = parseOrigin(value, option);
    else if (option === "--canonical-origin") args.canonicalOrigin = parseOrigin(value, option);
    else if (option === "--claim-flag" && ["on", "off"].includes(value)) args.claimFlagOn = value === "on";
    else throw new Error(`invalid option or value: ${option}`);
  }
  if (!args.origin) throw new Error("--origin https://host is required");
  args.canonicalOrigin ||= args.origin;
  return args;
}

export async function runProbe(probe, origin, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const response = await fetchImpl(`${origin}${probe.path}`, {
    method: probe.method, redirect: "manual", credentials: "omit",
    headers: probe.body ? { "content-type": "application/json" } : undefined,
    body: probe.body ? JSON.stringify(probe.body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return evaluate(probe, { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: await response.text() });
}

export async function main(argv, { fetchImpl = fetch, log = console.log, timeoutMs = 15000 } = {}) {
  let args;
  try { args = parseArgs(argv); } catch (error) { log(error.message); return 1; }
  log(`Request origin: ${args.origin}; expected canonical origin: ${args.canonicalOrigin}`);
  let failed = 0;
  for (const probe of buildProbes(args.origin, args)) {
    let result;
    try { result = await runProbe(probe, args.origin, { fetchImpl, timeoutMs }); }
    catch { result = verdict(false, "request failed: transport unavailable"); }
    if (!result.ok) failed += 1;
    log(`${result.status.toUpperCase()}  [${probe.category}] ${probe.name}: ${result.detail}`);
  }
  log(failed ? `${failed} public check(s) failed or blocked` : "All public checks passed");
  log("Authenticated/provider acceptance: not run (Neon Auth delivery/session revocation, OAuth registration/consent/claim, email redemption, signed payments, member mail preferences, the weekly mail pass, actual scans and merchant journeys).");
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
