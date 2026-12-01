import { describe, expect, it, vi } from "vitest";
import zhHkMessages from "../lib/messages/zh-HK.json";
import { buildProbes, evaluate, evaluateAuthenticatedClaimRedirect, main, parseArgs, runProbe } from "../scripts/launch-check.mjs";

const origin = "https://example.test";
const finalOrigin = "https://merchant.test";
const reply = (status: number, body = "", headers: Record<string, string> = {}) => ({ status, body, headers });
const json = (status: number, error: string) => reply(status, JSON.stringify({ error }));
const probe = (name: string, canonicalOrigin = origin, claimFlagOn = true) => buildProbes(origin, { canonicalOrigin, claimFlagOn }).find((p) => p.name === name)!;
const metadata = (host = origin) => `<LINK HREF='${host}/zh-HK/pricing' REL='canonical'>` +
  ["zh-HK", "en", "zh-TW", "x-default"].map((locale) => `<link href='${host}/${locale === "x-default" ? "zh-HK" : locale}/pricing' HREFLANG='${locale}' rel='alternate'>`).join("");

const sitemapEntries = (host = origin) => ["zh-HK", "en", "zh-TW"].map((locale) => `<url><loc>${host}/${locale}</loc></url>`).join("");
const sitemapXml = (entries = sitemapEntries()) => `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`;
const robotsText = (host = origin) => `User-Agent: *\nAllow: /\nDisallow: /*/owner/\n\nSitemap: ${host}/sitemap.xml`;

const closedLabel = zhHkMessages.commercial.notOpen;
const closedPricing = `<main class="pricing-page">
  <section class="pricing-featured"><p class="limitation-note"><a href="https://wa.me/85291234567">${closedLabel}</a></p></section>
  <section class="pricing-faq"><div><p>${closedLabel}</p></div></section>
</main>`;

function fixtureFetch(canonicalOrigin = origin, pricing = "") {
  return vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    const bodies: Record<string, { status: number; body: string }> = {
      "/zh-HK/pricing": reply(200, metadata(canonicalOrigin) + pricing),
      "/robots.txt": reply(200, robotsText(canonicalOrigin)),
      "/sitemap.xml": reply(200, sitemapXml(sitemapEntries(canonicalOrigin))),
      "/api/owner/magic-link": json(400, "invalid_email"),
      "/api/oauth/google/claim/start": json(401, "unauthenticated"),
      "/api/webhooks/stripe": json(400, "Missing stripe-signature header"),
      "/api/cron/dispatch": json(401, "unauthorized"),
      "/api/workspaces/00000000-0000-4000-8000-000000000000/my-mail-preferences": json(401, "unauthenticated"),
      "/api/scan/start": json(400, "market must be HK or TW"),
    };
    const r = bodies[url.pathname] ?? reply(200, `<HTML data-theme='light' LANG='${url.pathname.slice(1)}'>`);
    return new Response(r.body, { status: r.status });
  });
}

describe("public launch checks", () => {
  it("lists bounded public probes without registration or fixture-mode claims", () => {
    const probes = buildProbes(origin, { claimFlagOn: true });
    expect(probes).toHaveLength(13);
    expect(probes.every((p) => p.category)).toBe(true);
    expect(probes.map((p) => p.name).join(" ")).not.toMatch(/registered|fixture guard/);
    expect(probes.filter((p) => p.method === "POST").map((p) => p.body)).toEqual([{}, {}, {}, { business_name: "launch-check", market: "XX", manual_entry: true }]);
  });

  it("checks the rendered Growth card and FAQ without following their links", () => {
    const billing = buildProbes(origin, { expectClosedBilling: true }).find(p => p.name === "closed Growth billing")!;
    expect(billing).toMatchObject({ method: "GET", path: "/zh-HK/pricing" });
    expect(evaluate(billing, reply(200, closedPricing)).ok).toBe(true);
    expect(evaluate(billing, reply(200, `<template>${closedPricing}</template>`)).ok).toBe(false);
    expect(evaluate(billing, reply(200, closedPricing.replace("class=\"limitation-note\"", "class=\"limitation-note\" hidden"))).ok).toBe(false);
    expect(evaluate(billing, reply(200, closedPricing.replace(`<p>${closedLabel}</p>`, "<p>Subscribe with Stripe</p>"))).ok).toBe(false);
    for (const checkout of ["/zh-HK/owner/sign-in?plan=%67rowth", "https://checkout.stripe.com/example"]) {
      const contradictory = closedPricing.replace("</main>", `<a href="${checkout}">Join Growth</a></main>`);
      expect(evaluate(billing, reply(200, contradictory))).toMatchObject({ ok: false, detail: "Growth signup or checkout link is present" });
    }
    expect(evaluate(billing, reply(503, closedPricing)).ok).toBe(false);
  });

  it("treats the cron endpoint and member mail preferences as closed without credentials", () => {
    expect(evaluate(probe("cron dispatch rejection"), json(401, "unauthorized")).ok).toBe(true);
    expect(evaluate(probe("member mail preference rejection"), json(401, "unauthenticated")).ok).toBe(true);
    // A 200 would mean the hosted origin accepts anonymous writes to either.
    expect(evaluate(probe("cron dispatch rejection"), reply(200, "{\"ok\":true}")).ok).toBe(false);
    expect(evaluate(probe("member mail preference rejection"), reply(200, "{\"ok\":true}")).ok).toBe(false);
    // A wrong error string is a different failure and must not pass as closed.
    expect(evaluate(probe("cron dispatch rejection"), json(401, "forbidden")).ok).toBe(false);
  });

  it("recognizes the anonymous authentication boundary with claim enabled", () => {
    expect(evaluate(probe("google claim start"), json(401, "unauthenticated")).ok).toBe(true);
  });

  it.each([302, 307])("rejects constructed %s redirects in an anonymous public check", (status) => {
    const result = evaluate(probe("google claim start"), reply(status, "", { location: "https://accounts.google.com/o/oauth2/v2/auth" }));
    expect(result.ok).toBe(false);
    expect(result.detail).not.toContain("redirect URI registered");
  });

  it("matches the flag-off route contract and rejects unavailable or misleading responses", () => {
    expect(evaluate(probe("google claim start", origin, false), json(404, "not_found")).ok).toBe(true);
    for (const r of [json(404, "not_found"), json(401, "different_error"), reply(401, "<html>Sign in</html>"), json(503, "unavailable"), reply(200)]) {
      expect(evaluate(probe("google claim start"), r).ok).toBe(false);
    }
    expect(evaluate(probe("google claim start"), json(503, "unavailable")).detail).toContain("configuration unavailable");
    expect(evaluate(probe("google claim start", origin, false), json(401, "unauthenticated")).ok).toBe(false);
    expect(evaluate(probe("google claim start", origin, false), reply(404, "generic proxy page")).ok).toBe(false);
  });

  it.each([
    [reply(404, "<html>private response marker</html>", { "content-type": "Text/HTML; charset=UTF-8" }), "an HTML response"],
    [reply(404, '{"error":"private response marker"', { "content-type": "application/problem+json" }), "malformed JSON"],
    [json(404, "private response marker"), "a different JSON error"],
    [reply(404, '{"message":"private response marker"}'), "JSON without an error string"],
    [reply(404, "private response marker", { "content-type": "application/private-response-marker" }), "a non-JSON response"],
    [reply(404), "an empty response"],
    [json(401, "not_found"), "the expected JSON error with a different status"],
  ])("classifies a closed-claim mismatch without printing the response", (response, kind) => {
    const result = evaluate(probe("google claim start", origin, false), response);
    expect(result).toEqual({ ok: false, status: "failed", detail: `${response.status} — expected 404 not_found; received ${kind}` });
  });

  it.each([302, 307])("separate authenticated evaluator accepts framework redirect %s without proving registration", (status) => {
    const result = evaluateAuthenticatedClaimRedirect(reply(status, "", { location: "https://accounts.google.com/o/oauth2/v2/auth?state=fixture" }));
    expect(result.ok).toBe(true);
    expect(result.detail).toContain("registration, consent and ownership not verified");
  });

  it.each(["https://accounts.google.com.attacker.test/o/oauth2/v2/auth", "http://accounts.google.com/o/oauth2/v2/auth", "https://accounts.google.com@attacker.test/o/oauth2/v2/auth", "https://accounts.google.com/wrong", "not-a-url"])("rejects an invalid consent target %s", (location) => {
    expect(evaluateAuthenticatedClaimRedirect(reply(307, "", { location })).ok).toBe(false);
  });

  it("does not accept a missing authenticated session as redirect evidence", () => {
    expect(evaluateAuthenticatedClaimRedirect(json(401, "unauthenticated")).ok).toBe(false);
  });

  it.each(["scan invalid-market rejection", "stripe unsigned signature rejection", "magic-link input rejection", "google claim start"])("records rate limiting as blocked for %s", (name) => {
    expect(evaluate(probe(name), reply(429))).toMatchObject({ ok: false, status: "blocked" });
  });

  it("requires the exact negative boundary response, not just a generic 400", () => {
    const cases = [
      ["scan invalid-market rejection", "market must be HK or TW"],
      ["stripe unsigned signature rejection", "Missing stripe-signature header"],
      ["magic-link input rejection", "invalid_email"],
    ];
    for (const [name, error] of cases) {
      expect(evaluate(probe(name), json(400, error)).ok).toBe(true);
      for (const r of [reply(400), json(400, "unrelated"), reply(500), reply(503), reply(200)]) expect(evaluate(probe(name), r).ok).toBe(false);
    }
  });

  it("accepts reordered and case-varied HTML attributes", () => {
    expect(evaluate(probe("locale page zh-HK"), reply(200, "<HTML data-theme='light' LANG='zh-hk'>")).ok).toBe(true);
    expect(evaluate(probe("canonical URL"), reply(200, metadata())).ok).toBe(true);
    expect(evaluate(probe("hreflang alternates"), reply(200, metadata())).ok).toBe(true);
  });

  it.each(["<html lang='zh-HK'", "<html lang='zh-HK>", "<!-- <html lang='zh-HK'> -->", "<script>const s = `<html lang='zh-HK'>`;</script>", "<html lang='en' lang='zh-HK'>"])("rejects malformed or non-markup language evidence %s", (body) => {
    expect(evaluate(probe("locale page zh-HK"), reply(200, body)).ok).toBe(false);
  });

  it("rejects wrong canonical origins and paths unless the alternate origin is explicit", () => {
    for (const name of ["canonical URL", "hreflang alternates"]) {
      expect(evaluate(probe(name), reply(200, metadata(finalOrigin))).ok).toBe(false);
      expect(evaluate(probe(name, finalOrigin), reply(200, metadata(finalOrigin))).ok).toBe(true);
      expect(evaluate(probe(name, finalOrigin), reply(200, metadata(finalOrigin).replaceAll("/pricing", "/wrong"))).ok).toBe(false);
      expect(evaluate(probe(name, finalOrigin), reply(503, metadata(finalOrigin))).ok).toBe(false);
      expect(evaluate(probe(name), reply(200, `<!-- ${metadata()} -->`)).ok).toBe(false);
    }
  });

  it("checks robots and sitemap against the explicit canonical origin", () => {
    const robots = reply(200, robotsText(finalOrigin));
    const sitemap = reply(200, sitemapXml(sitemapEntries(finalOrigin)));
    for (const [name, response] of [["robots.txt", robots], ["sitemap.xml", sitemap]] as const) {
      expect(evaluate(probe(name), response).ok).toBe(false);
      expect(evaluate(probe(name, finalOrigin), response).ok).toBe(true);
    }
  });
});

describe("launch-check command", () => {
  it("defaults canonical origin and keeps the existing command syntax", () => {
    expect(parseArgs(["--origin", `${origin}/`, "--claim-flag", "on"])).toEqual({ origin, canonicalOrigin: origin, claimFlagOn: true, expectClosedBilling: false });
    expect(parseArgs(["--expect-closed-billing", "--origin", origin]).expectClosedBilling).toBe(true);
  });

  it.each([[], ["--origin", "https://user:pass@example.test"], ["--origin", `${origin}/path`], ["--origin", `${origin}?token=x`], ["--origin", "file:///tmp"], ["--origin", origin, "--canonical-origin", "bad"], ["--origin", origin, "--claim-flag", "typo"]].map((argv) => ({ argv })))("rejects invalid arguments $argv", ({ argv }) => {
    expect(() => parseArgs(argv)).toThrow();
  });

  it("passes public fixtures while explicitly leaving provider acceptance not run", async () => {
    const fetchImpl = fixtureFetch(finalOrigin);
    const log = vi.fn();
    const exit = await main(["--origin", origin, "--canonical-origin", finalOrigin, "--claim-flag", "on"], { fetchImpl, log });
    expect(exit).toBe(0);
    expect(log.mock.calls.flat().join("\n")).toContain("Authenticated/provider acceptance: not run");
    expect(log.mock.calls.flat().join("\n")).not.toContain("redirect URI registered");
    for (const [url, init] of fetchImpl.mock.calls) {
      expect(new URL(String(url)).origin).toBe(origin);
      expect(init).toMatchObject({ redirect: "manual", credentials: "omit" });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.headers ?? {}).not.toHaveProperty("authorization");
      expect(init?.headers ?? {}).not.toHaveProperty("cookie");
    }
  });

  it("includes the pricing check only on request and fails if the closed state is absent", async () => {
    const args = ["--origin", origin, "--claim-flag", "on", "--expect-closed-billing"];
    const log = vi.fn();
    const fetchImpl = fixtureFetch(origin, closedPricing);
    expect(await main(args, { fetchImpl, log })).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(14);
    expect(log.mock.calls.flat()).toContain("PASSED  [public pricing] closed Growth billing: Growth card and FAQ show closed billing with no signup link");
    expect(await main(args, { fetchImpl: fixtureFetch(), log })).toBe(1);
    expect(log.mock.calls.flat()).toContain("FAILED  [public pricing] closed Growth billing: pricing content missing");
  });

  it.each([429, 503, 307])("returns nonzero for unexpected or blocked status %s", async (status) => {
    const log = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("{}", { status }));
    expect(await main(["--origin", origin], { fetchImpl, log })).toBe(1);
    expect(log.mock.calls.flat().join("\n")).toContain(status === 429 ? "BLOCKED" : "FAILED");
  });

  it("aborts a stalled request and returns nonzero while continuing other probes", async () => {
    const stalled = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
    }));
    await expect(runProbe(probe("google claim start"), origin, { fetchImpl: stalled, timeoutMs: 5 })).rejects.toMatchObject({ name: "TimeoutError" });
    const fetchImpl = fixtureFetch();
    fetchImpl.mockImplementationOnce(stalled);
    const log = vi.fn();
    expect(await main(["--origin", origin, "--claim-flag", "on"], { fetchImpl, log, timeoutMs: 5 })).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(13);
    expect(log.mock.calls.flat().join("\n")).toContain("request failed:");
  });
});

it("does not read language or canonical metadata from inert elements", () => {
  expect(evaluate(probe("locale page zh-HK"), reply(200, '<html lang="en"><body><textarea><html lang="zh-HK"></textarea></body></html>')).ok).toBe(false);
  for (const wrapper of ["template", "script", "textarea"]) {
    expect(evaluate(probe("canonical URL"), reply(200, `<html><head><${wrapper}>${metadata()}</${wrapper}></head></html>`)).ok).toBe(false);
    expect(evaluate(probe("hreflang alternates"), reply(200, `<html><head><${wrapper}>${metadata()}</${wrapper}></head></html>`)).ok).toBe(false);
  }
});

it("counts canonical and hreflang relations in multi-token rel attributes", () => {
  expect(evaluate(probe("canonical URL"), reply(200, metadata().replace("REL='canonical'", "REL='Canonical other'"))).ok).toBe(true);
  const duplicate = `<link rel="other CANONICAL" href="${finalOrigin}/zh-HK/pricing">`;
  expect(evaluate(probe("canonical URL"), reply(200, metadata() + duplicate)).ok).toBe(false);
  const alternate = `<link rel="other ALTERNATE" hreflang="en" href="${finalOrigin}/en/pricing">`;
  expect(evaluate(probe("hreflang alternates"), reply(200, metadata() + alternate)).ok).toBe(false);
});

it("requires the owner exclusion in the wildcard robots group and one canonical sitemap", () => {
  const robots = probe("robots.txt");
  expect(evaluate(robots, reply(200, robotsText().replace("User-Agent: *", "user-agent: * # all crawlers"))).ok).toBe(true);
  for (const body of [
    robotsText().replace("User-Agent: *", "User-Agent: OtherBot"),
    robotsText().replace("Disallow: /*/owner/", "User-Agent: OtherBot\nDisallow: /*/owner/"),
    `${robotsText()}\nSitemap: ${finalOrigin}/sitemap.xml`,
  ]) {
    expect(evaluate(robots, reply(200, body)).ok).toBe(false);
  }
});

it("validates every sitemap entry alongside the three locale homepages", () => {
  const sitemap = probe("sitemap.xml");
  const entries = sitemapEntries();
  expect(evaluate(sitemap, reply(200, sitemapXml(entries + `<url><loc>${origin}/en/pricing</loc></url>`))).ok).toBe(true);
  for (const extra of [
    `<loc>${finalOrigin}/en/pricing</loc>`, `<loc>${origin}/en/owner/example</loc>`,
    `<loc>${origin}/zh-HK/%72/example</loc>`, `<loc>${origin}/en</loc>`,
    `<loc>${origin}/en/pricing</loc><loc>${origin}/en/trust</loc>`,
    "<loc>/en/trust</loc>", "<lastmod>2026-11-24</lastmod>",
  ]) {
    expect(evaluate(sitemap, reply(200, sitemapXml(entries + `<url>${extra}</url>`))).ok).toBe(false);
  }
  for (const body of [sitemapXml(`<!-- ${entries} -->`), sitemapXml().replace("</urlset>", ""), `<root>${sitemapXml()}</root>`, `<urlset>${entries}</urlset>`]) {
    expect(evaluate(sitemap, reply(200, body)).ok).toBe(false);
  }
});
